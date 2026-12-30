import * as admin from "firebase-admin";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { dossierSchema, loadProduct } from "../core/dossier.utils";
import { assurePath, cabinetPath, chatMessagesPath, chatPath, chatsPath, dossierPath } from "../core/firestore-paths";
import {
  chatExpiresAt,
  EMPTY_NEED,
  enabledInsurersFor,
  normalizeNeed,
  type CanonicalData,
  type ChatConversation,
  type ChatReply,
  type DossierStatus,
  type NeedInput,
} from "../shared/index.js";
import type { ChatDecision, ChatDossier, ChatState, ChatTurn } from "./chat.logic";

/** Messages relus par l'IA à chaque tour : au-delà, le dossier dit déjà ce qui a été répondu. */
const HISTORY_SIZE = 20;

export type StoredChat = Pick<ChatConversation, "assureId" | "productId" | "dossierId" | "pendingClient">;

/** Une conversation du courtier, et d'elle seule : le chemin contient son uid. */
export interface ChatOwner {
  cabinetId: string;
  uid: string;
}

export async function loadChat({ cabinetId, uid }: ChatOwner, chatId: string): Promise<StoredChat> {
  const chat = await admin
    .firestore()
    .doc(chatPath(cabinetId, uid, chatId))
    .get();
  if (!chat.exists) throw new HttpsError("not-found", "Conversation introuvable.");
  return {
    assureId: (chat.get("assureId") as string | null) ?? null,
    productId: (chat.get("productId") as string | null) ?? null,
    dossierId: (chat.get("dossierId") as string | null) ?? null,
    pendingClient: (chat.get("pendingClient") as StoredChat["pendingClient"]) ?? null,
  };
}

/** Chaque message repousse la suppression automatique de la conversation (D-11). */
export const touched = () => ({
  updatedAt: FieldValue.serverTimestamp(),
  expiresAt: Timestamp.fromDate(chatExpiresAt(new Date())),
});

/** Range le message du courtier AVANT d'appeler l'IA : il n'est jamais perdu, même si elle ne répond pas. */
export async function saveBrokerMessage(
  { cabinetId, uid }: ChatOwner,
  chatId: string | null,
  text: string,
): Promise<{ chatId: string; messageId: string }> {
  const db = admin.firestore();
  const chatRef = chatId ? db.doc(chatPath(cabinetId, uid, chatId)) : db.collection(chatsPath(cabinetId, uid)).doc();
  const messageRef = db.collection(chatMessagesPath(cabinetId, uid, chatRef.id)).doc();
  const batch = db.batch();
  if (chatId) {
    batch.update(chatRef, touched());
  } else {
    batch.create(chatRef, {
      title: text.replace(/\s+/g, " ").slice(0, 80),
      assureId: null,
      productId: null,
      dossierId: null,
      createdAt: FieldValue.serverTimestamp(),
      ...touched(),
    });
  }
  batch.create(messageRef, { role: "courtier", text, failure: null, createdAt: FieldValue.serverTimestamp() });
  await batch.commit();
  return { chatId: chatRef.id, messageId: messageRef.id };
}

/** Ajoute la réponse du chat et retient ce dont on parle. */
export async function saveReply(
  { cabinetId, uid }: ChatOwner,
  chatId: string,
  decision: ChatDecision,
  context: Partial<StoredChat> = {},
): Promise<ChatReply> {
  const db = admin.firestore();
  const messageRef = db.collection(chatMessagesPath(cabinetId, uid, chatId)).doc();
  const batch = db.batch();
  batch.update(db.doc(chatPath(cabinetId, uid, chatId)), {
    ...context,
    productId: decision.productId,
    ...(decision.pendingClient !== undefined ? { pendingClient: decision.pendingClient } : {}),
    ...touched(),
  });
  batch.create(messageRef, {
    role: "assistant",
    text: decision.text,
    action: decision.action,
    actionStatus: decision.action ? "proposed" : null,
    createdAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
  return { chatId, messageId: messageRef.id, text: decision.text, action: decision.action };
}

export async function lastTurns({ cabinetId, uid }: ChatOwner, chatId: string): Promise<ChatTurn[]> {
  const messages = await admin
    .firestore()
    .collection(chatMessagesPath(cabinetId, uid, chatId))
    .orderBy("createdAt", "desc")
    .limit(HISTORY_SIZE)
    .get();
  return messages.docs
    .reverse()
    .map(doc => ({ role: doc.get("role") as ChatTurn["role"], text: doc.get("text") as string }));
}

/** Client, produits et dossier de la conversation, relus à chaque fois : ils ont pu changer hors du chat. */
export async function loadState(cabinetId: string, chat: StoredChat): Promise<ChatState> {
  const db = admin.firestore();
  return db.runTransaction(async tx => {
    const [cabinet, products, assure, dossierDoc] = await Promise.all([
      tx.get(db.doc(cabinetPath(cabinetId))),
      tx.get(db.collection("ci_products").where("active", "==", true)),
      chat.assureId ? tx.get(db.doc(assurePath(cabinetId, chat.assureId))) : null,
      chat.dossierId ? tx.get(db.doc(dossierPath(cabinetId, chat.dossierId))) : null,
    ]);
    const enabled = (cabinet.get("enabledProducts") as string[] | undefined) ?? [];
    let dossier: ChatDossier | null = null;
    if (dossierDoc?.exists && !dossierDoc.get("deletedAt")) {
      const productId = dossierDoc.get("productId") as string;
      const chosen = (dossierDoc.get("insurerIds") as string[] | undefined) ?? [];
      const offered = enabledInsurersFor(cabinet.data(), productId);
      const need = dossierDoc.get("needAnalysis") as (Partial<NeedInput> & { validatedAt?: unknown }) | null;
      dossier = {
        id: dossierDoc.id,
        status: dossierDoc.get("status") as DossierStatus,
        schema: await dossierSchema(tx, cabinetId, dossierDoc),
        data: (dossierDoc.get("data") as CanonicalData | undefined) ?? {},
        guarantees: (await loadProduct(tx, cabinetId, productId)).guaranteeCatalog,
        need: need ? normalizeNeed({ ...EMPTY_NEED, ...need }) : null,
        needValidated: !!need?.validatedAt,
        // Un extranet décoché depuis serait refusé par `tarification-lancer`.
        insurerIds: chosen.length ? chosen.filter(id => offered.includes(id)) : offered,
      };
    }
    return {
      products: products.docs
        .filter(doc => !enabled.length || enabled.includes(doc.id))
        .map(doc => ({ id: doc.id, name: (doc.get("name") as string | undefined) ?? doc.id })),
      assureId: assure?.exists && !assure.get("deletedAt") ? assure.id : null,
      productId: chat.productId,
      dossier,
    };
  });
}

/** Supprime, avec leurs messages, les conversations dont la date de suppression est passée. Renvoie leur nombre. */
export async function deleteExpiredChats(now = new Date()): Promise<number> {
  const db = admin.firestore();
  let deleted = 0;
  // Cabinet par cabinet, membre par membre : une recherche sur tous les cabinets demanderait un index à déployer sur le
  // projet Firebase partagé (D-06). `listDocuments` rend aussi les membres retirés dont il reste des conversations.
  for (const cabinet of await db.collection("ci_cabinets").listDocuments()) {
    for (const member of await cabinet.collection("ci_members").listDocuments()) {
      const expired = await member.collection("ci_chats").where("expiresAt", "<=", Timestamp.fromDate(now)).get();
      for (const chat of expired.docs) {
        await db.recursiveDelete(chat.ref);
        deleted++;
      }
    }
  }
  return deleted;
}
