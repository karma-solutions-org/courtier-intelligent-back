import * as admin from "firebase-admin";
import { logger } from "firebase-functions/v2";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { getActiveMembership, requireId } from "../core/auth.utils";
import { CALLABLE_OPTIONS, REGION_ID } from "../core/config";
import { assurePath, chatMessagesPath, dossierPath } from "../core/firestore-paths";
import { GEMINI_API_KEY, geminiApiKey, generateWithGemini, runIaCall } from "../core/gemini.utils";
import {
  CHAT_ACTION_OUTCOMES,
  CHAT_MAX_MESSAGE,
  type ChatAction,
  type ChatActionOutcome,
  type ChatFailure,
  type ChatReply,
} from "../shared/index.js";
import {
  buildSystemPrompt,
  decide,
  nextRequest,
  openDocument,
  proposeClient,
  proposeDossier,
  proposePricing,
  toContents,
  type ChatDecision,
} from "./chat.logic";
import {
  type ChatOwner,
  deleteExpiredChats,
  lastTurns,
  loadChat,
  loadState,
  saveBrokerMessage,
  saveReply,
  type StoredChat,
} from "./chat.store";

const MAX_OUTPUT_TOKENS = 4000;

const FAILURES: readonly ChatFailure[] = ["ia_quota", "ia_upstream", "ia_not_configured"];
const failureOf = (error: unknown): ChatFailure => {
  const reason = error instanceof HttpsError ? (error.details as { reason?: ChatFailure } | undefined)?.reason : null;
  return reason && FAILURES.includes(reason) ? reason : "error";
};

const messageRef = ({ cabinetId, uid }: ChatOwner, chatId: string, messageId: string) =>
  admin.firestore().doc(`${chatMessagesPath(cabinetId, uid, chatId)}/${messageId}`);

/** Message du courtier à traiter : un nouveau texte, ou un message resté sans réponse (`messageId`). */
async function receive(
  owner: ChatOwner,
  data: Record<string, unknown>,
): Promise<{ chatId: string; messageId: string }> {
  const chatId = data.chatId === undefined || data.chatId === null ? null : requireId(data.chatId, "conversation");
  if (chatId && data.messageId) {
    const messageId = requireId(data.messageId, "message");
    const message = await messageRef(owner, chatId, messageId).get();
    if (!message.exists || !message.get("failure")) {
      throw new HttpsError("failed-precondition", "Ce message a déjà sa réponse.", { reason: "already_answered" });
    }
    return { chatId, messageId };
  }
  const text = typeof data.text === "string" ? data.text.trim() : "";
  if (!text) throw new HttpsError("invalid-argument", "Écrivez un message.");
  if (text.length > CHAT_MAX_MESSAGE) {
    throw new HttpsError("invalid-argument", `Message trop long (${CHAT_MAX_MESSAGE} caractères maximum).`);
  }
  if (chatId) await loadChat(owner, chatId);
  return saveBrokerMessage(owner, chatId, text);
}

/** « Joindre un document » : le chat ouvre la lecture, l'app envoie les fichiers et montre ce qui est lu. */
async function attachDocument(owner: ChatOwner, data: Record<string, unknown>): Promise<ChatReply> {
  const chatId = requireId(data.chatId, "conversation");
  const decision = openDocument(await loadState(owner.cabinetId, await loadChat(owner, chatId)));
  if (!decision.action) throw new HttpsError("failed-precondition", decision.text, { reason: "no_document" });
  await saveBrokerMessage(owner, chatId, "Je joins un document.");
  return saveReply(owner, chatId, decision);
}

/**
 * Un message du courtier → une réponse et, au plus, UNE action proposée (D-08). Rien n'est exécuté ici : l'app exécute
 * l'action après confirmation (`CHAT_ACTIONS[type].confirm`), puis appelle `chat-terminerAction`.
 * Compte un appel d'IA du cabinet (`limits.appelsIaParMois`), rendu si l'IA n'a pas répondu ; le message, lui, reste dans
 * la conversation avec la raison de l'échec et se renvoie par son `messageId`. Aucun contenu n'est journalisé.
 * Données : { chatId?, text } ou { chatId, messageId } → ChatReply. { chatId, document: true } : le courtier joint un
 * document à son dossier, sans appel d'IA ici (sa lecture, elle, en compte un : `documents-analyser`).
 */
export const envoyer = onCall({ ...CALLABLE_OPTIONS, secrets: [GEMINI_API_KEY], timeoutSeconds: 90 }, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const owner = { cabinetId, uid };
  const data = (request.data ?? {}) as Record<string, unknown>;
  if (data.document === true) return attachDocument(owner, data);
  const { chatId, messageId } = await receive(owner, data);
  const ref = messageRef(owner, chatId, messageId);

  try {
    const chat = await loadChat(owner, chatId);
    const [state, turns] = await Promise.all([loadState(cabinetId, chat), lastTurns(owner, chatId)]);
    const apiKey = geminiApiKey();
    const { result } = await runIaCall(cabinetId, () =>
      generateWithGemini(apiKey, {
        systemInstruction: { parts: [{ text: buildSystemPrompt(state) }] },
        contents: toContents(turns),
        generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS, responseMimeType: "application/json", temperature: 0 },
      }),
    );
    if (!result) {
      throw new HttpsError(
        "unavailable",
        "L'assistant ne répond pas pour le moment. Votre message est conservé : réessayez dans un instant.",
        { reason: "ia_upstream" },
      );
    }
    const reply = await saveReply(owner, chatId, decide(result.text, state, turns));
    await ref.update({ failure: null });
    return reply;
  } catch (error) {
    const failure = failureOf(error);
    await ref.update({ failure });
    if (failure === "error") logger.error("chat-envoyer : réponse impossible", { chatId, code: errorCode(error) });
    // L'app retrouve la conversation et le message à renvoyer, y compris quand la conversation vient d'être créée.
    const known = error instanceof HttpsError;
    throw new HttpsError(
      known ? error.code : "internal",
      known ? error.message : "La réponse n'a pas abouti. Votre message est conservé : réessayez.",
      { ...((known ? error.details : null) as object | null), reason: failure, chatId, messageId },
    );
  }
});

const errorCode = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/** Le client ou le dossier rendu par l'app existe bien dans ce cabinet. */
async function requireExisting(path: string, label: string): Promise<admin.firestore.DocumentSnapshot> {
  const doc = await admin.firestore().doc(path).get();
  if (!doc.exists || doc.get("deletedAt")) throw new HttpsError("not-found", `${label} introuvable.`);
  return doc;
}

/** Ce que l'action exécutée change dans la conversation : le client ou le dossier dont on parle désormais. */
async function resultOf(
  cabinetId: string,
  action: ChatAction,
  data: Record<string, unknown>,
): Promise<Partial<StoredChat>> {
  if (action.type === "chercher_client" && !data.assureId) return { assureId: null, dossierId: null };
  if (action.type === "chercher_client" || action.type === "creer_client") {
    const assure = await requireExisting(assurePath(cabinetId, requireId(data.assureId, "client")), "Client");
    return { assureId: assure.id, dossierId: null, pendingClient: null };
  }
  if (action.type === "creer_dossier") {
    const dossier = await requireExisting(dossierPath(cabinetId, requireId(data.dossierId, "dossier")), "Dossier");
    if (dossier.get("assureId") !== action.assureId) {
      throw new HttpsError("invalid-argument", "Ce dossier n'est pas celui du client de la conversation.");
    }
    return { dossierId: dossier.id };
  }
  return {};
}

/** Étape suivante, sans appel d'IA : elle ne dépend que de l'action faite et de l'état du dossier. */
async function nextStep(cabinetId: string, action: ChatAction, chat: StoredChat): Promise<ChatDecision> {
  const { productId } = chat;
  if (action.type === "chercher_client" && !chat.assureId) {
    if (chat.pendingClient) {
      const proposal = proposeClient(chat.pendingClient, productId);
      return { ...proposal, text: `Aucun client trouvé pour « ${action.query} ». ${proposal.text}` };
    }
    return {
      text: `Aucun client trouvé pour « ${action.query} ». Donnez-moi son nom et son prénom pour le créer.`,
      action: null,
      productId,
    };
  }
  if (action.type === "lancer_tarification") {
    return {
      text: "La tarification est lancée : suivez-la dans l'onglet Tarification du dossier.",
      action: null,
      productId,
    };
  }
  const state = await loadState(cabinetId, chat);
  if (action.type === "chercher_client" || action.type === "creer_client") return proposeDossier(state);
  if (action.type === "valider_besoin") return proposePricing(state);
  return {
    text: state.dossier ? nextRequest(state.dossier) : "Ce dossier n'est plus disponible.",
    action: null,
    productId,
  };
}

/**
 * Rend compte d'une action : faite (`done`), refusée par le courtier (`cancelled`) ou en échec (`failed`). Renvoie la
 * suite de la conversation, sans appel d'IA. Une action ne se termine qu'une fois.
 * Données : { chatId, messageId, outcome, assureId?, dossierId? } → ChatReply.
 */
export const terminerAction = onCall(CALLABLE_OPTIONS, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const owner = { cabinetId, uid };
  const data = (request.data ?? {}) as Record<string, unknown>;
  const chatId = requireId(data.chatId, "conversation");
  const messageId = requireId(data.messageId, "message");
  const outcome = data.outcome as ChatActionOutcome;
  if (!CHAT_ACTION_OUTCOMES.includes(outcome)) throw new HttpsError("invalid-argument", "Résultat invalide.");

  const chat = await loadChat(owner, chatId);
  const ref = messageRef(owner, chatId, messageId);
  const action = (await ref.get()).get("action") as ChatAction | null | undefined;
  if (!action) throw new HttpsError("not-found", "Action introuvable.");
  const result = outcome === "done" ? await resultOf(cabinetId, action, data) : {};

  await admin.firestore().runTransaction(async tx => {
    if ((await tx.get(ref)).get("actionStatus") !== "proposed") {
      throw new HttpsError("failed-precondition", "Cette action est déjà terminée.", { reason: "action_finished" });
    }
    tx.update(ref, { actionStatus: outcome });
  });

  if (outcome !== "done") {
    const text =
      outcome === "cancelled"
        ? "D'accord, je ne fais rien. Que voulez-vous changer ?"
        : "L'action n'a pas abouti. Vous pouvez me la redemander.";
    return saveReply(owner, chatId, { text, action: null, productId: chat.productId });
  }
  return saveReply(owner, chatId, await nextStep(cabinetId, action, { ...chat, ...result }), result);
});

/** Chaque nuit : supprime les conversations sans message depuis 3 mois (D-11). Clients et dossiers créés restent. */
export const nettoyer = onSchedule(
  { schedule: "every day 03:00", timeZone: "Europe/Paris", region: REGION_ID, timeoutSeconds: 540 },
  async () => {
    const deleted = await deleteExpiredChats();
    logger.info(`chat-nettoyer : ${deleted} conversation(s) supprimée(s)`);
  },
);
