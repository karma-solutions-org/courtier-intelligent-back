// Tests d'intégration du chat (D-08, D-11) dans les emulators, avec le faux service d'IA (scripts/fake-ia.mjs) :
// proposition sans exécution, conversations privées, message conservé quand l'IA ne répond pas, quota, suppression à 3 mois.
// Lancé après les autres fichiers (npm run test:integration) : extension.integration.test.mjs écoute sur le même port.
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startFakeIa } from "../scripts/fake-ia.mjs";
import { call, cocherExtranetsAuto, completeAutoData, DEVICE_A, ops, ouvrir, PASSWORD, signIn } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { createCabinet } = require("../lib/core/cabinet.utils.js");
const { setCabinetClaims } = require("../lib/core/auth.utils.js");
const { deleteExpiredChats } = require("../lib/chat/chat.store.js");

admin.initializeApp({ projectId: "demo-courtier-intelligent" });
const db = admin.firestore();

let ia;
let cabinetId;
let courtierUid;
let token;
let adminToken;

const send = (text, chatId, as = token) => call("chat-envoyer", as, { text, ...(chatId ? { chatId } : {}) });
const finish = (reply, outcome, ids = {}) =>
  call("chat-terminerAction", token, { chatId: reply.chatId, messageId: reply.messageId, outcome, ...ids });
const chatDoc = chatId => db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}/ci_chats/${chatId}`);
const messages = async chatId =>
  (await chatDoc(chatId).collection("ci_messages").orderBy("createdAt").get()).docs.map(d => ({
    id: d.id,
    ...d.data(),
  }));
const count = async name => (await db.collection(`ci_cabinets/${cabinetId}/${name}`).get()).size;
const usageDoc = () => db.doc(`ci_cabinets/${cabinetId}/ci_usage/ia-${new Date().toISOString().slice(0, 7)}`);
const calls = async () => (await usageDoc().get()).get("calls") ?? 0;

const SEARCH = {
  type: "chercher_client",
  recherche: "Hugo Petit",
  produit: "auto",
  client: { firstName: { value: "Hugo", quote: "Hugo Petit" }, lastName: { value: "Petit", quote: "Hugo Petit" } },
};

const HELLO = { bonjour: { type: "question", message: "Pour quel client ?" } };

before(async () => {
  ia = await startFakeIa();
  ops("seed-catalog");
  const owner = await admin.auth().createUser({ email: "admin-chat@test.fr", password: PASSWORD });
  const courtier = await admin.auth().createUser({ email: "courtier-chat@test.fr", password: PASSWORD });
  courtierUid = courtier.uid;
  cabinetId = await createCabinet({ name: "Cabinet Chat", orias: null, ownerUid: owner.uid, planId: "essentiel" });
  await db
    .doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`)
    .set({ email: "courtier-chat@test.fr", role: "courtier", status: "active" });
  await setCabinetClaims(courtierUid, cabinetId, "courtier");
  await cocherExtranetsAuto(db, cabinetId);
  [token, adminToken] = await Promise.all([signIn("courtier-chat@test.fr"), signIn("admin-chat@test.fr")]);
  await Promise.all([ouvrir(token, DEVICE_A), ouvrir(adminToken, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")]);
});

after(() => ia.close());

describe("Parcours d'un client nouveau", () => {
  it("doit proposer chaque étape sans rien écrire lui-même, de la recherche à la tarification", async () => {
    // étant donné
    ia.setReplies({
      "assurance auto pour Hugo Petit": SEARCH,
      "tiers avec la responsabilité civile": {
        type: "valider_besoin",
        besoin: {
          coverageLevel: { value: "tiers", quote: "tiers" },
          garanties: [{ code: "RC", obligatoire: true, quote: "responsabilité civile" }],
        },
      },
    });

    // quand : le courtier nomme un client
    const search = (await send("assurance auto pour Hugo Petit")).data;

    // alors
    assert.deepEqual(search.action, { type: "chercher_client", query: "Hugo Petit" });

    // quand : l'app ne trouve personne
    const create = (await finish(search, "done")).data;

    // alors : la création est proposée, rien n'est créé
    assert.equal(create.action.type, "creer_client");
    assert.equal(create.action.client.lastName, "Petit");
    assert.equal(await count("ci_assures"), 0);

    // quand : le courtier confirme, l'app crée le client par sa function habituelle
    const { id: assureId } = (await call("assures-creer", token, create.action.client)).data;
    const dossierProposal = (await finish(create, "done", { assureId })).data;

    // alors
    assert.deepEqual(dossierProposal.action, { type: "creer_dossier", assureId, productId: "auto" });
    assert.equal(await count("ci_dossiers"), 0);

    // quand : dossier créé
    const { dossierId } = (await call("dossiers-creer", token, { assureId, productId: "auto" })).data;
    const ask = (await finish(dossierProposal, "done", { dossierId })).data;

    // alors : le chat demande ce qui manque
    assert.equal(ask.action, null);
    assert.match(ask.text, /Il me faut encore/);

    // quand : dossier complété, le courtier dicte la couverture
    await call("dossiers-sauvegarder", token, { dossierId, patch: completeAutoData() });
    const need = (await send("tiers avec la responsabilité civile", search.chatId)).data;

    // alors : le besoin est accepté tel quel par les functions du projet
    assert.equal(need.action?.type, "valider_besoin", need.text);
    await call("dossiers-changerStatut", token, { dossierId, status: "complet" });
    const saved = await call("dossiers-enregistrerBesoin", token, { dossierId, need: need.action.need });
    assert.equal(saved.error, undefined);
    await call("dossiers-validerBesoin", token, { dossierId });

    // quand
    const pricing = (await finish(need, "done")).data;

    // alors : la tarification est proposée, aucun job n'est lancé
    assert.equal(pricing.action?.type, "lancer_tarification", pricing.text);
    assert.ok(pricing.action.insurerIds.length > 0);
    assert.equal((await db.collection(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs`).get()).size, 0);
    const [insurerId] = pricing.action.insurerIds;
    assert.equal((await call("tarification-lancer", token, { dossierId, insurerId })).error, undefined);
    // Deux messages du courtier : deux appels d'IA. Les suites n'en consomment pas.
    assert.equal(await calls(), 2);
  });
});

describe("Action proposée", () => {
  let reply;

  beforeEach(async () => {
    ia.setReplies({ "assurance auto pour Hugo Petit": SEARCH });
    reply = (await send("assurance auto pour Hugo Petit")).data;
  });

  it("doit ne rien faire quand le courtier refuse", async () => {
    // quand
    const next = await finish(reply, "cancelled");

    // alors
    assert.equal(next.data.action, null);
    assert.equal((await messages(reply.chatId))[1].actionStatus, "cancelled");
  });

  it("doit ne se terminer qu'une fois", async () => {
    // quand
    await finish(reply, "cancelled");
    const again = await finish(reply, "done");

    // alors
    assert.equal(again.error?.details?.reason, "action_finished");
  });

  it("doit refuser un client qui n'existe pas dans le cabinet", async () => {
    // quand
    const refused = await finish(reply, "done", { assureId: "inconnu" });

    // alors
    assert.equal(refused.error?.status, "NOT_FOUND");
    assert.equal((await messages(reply.chatId))[1].actionStatus, "proposed");
  });
});

describe("Document joint par le courtier", () => {
  const attach = chatId => call("chat-envoyer", token, { chatId, document: true });

  it("doit refuser tant que la conversation n'a pas de dossier, sans rien y écrire", async () => {
    // étant donné
    ia.setReplies(HELLO);
    const { chatId } = (await send("bonjour")).data;

    // quand
    const refused = await attach(chatId);

    // alors
    assert.equal(refused.error?.details?.reason, "no_document");
    assert.equal((await messages(chatId)).length, 2);
  });

  it("doit ouvrir la lecture sans appel d'IA, puis demander ce qui manque encore", async () => {
    // étant donné
    ia.setReplies(HELLO);
    const { chatId } = (await send("bonjour")).data;
    const { id: assureId } = (
      await call("assures-creer", token, { type: "particulier", firstName: "Ana", lastName: "Roy" })
    ).data;
    const { dossierId } = (await call("dossiers-creer", token, { assureId, productId: "auto" })).data;
    await chatDoc(chatId).update({ assureId, productId: "auto", dossierId });
    const before = await calls();

    // quand
    const reading = (await attach(chatId)).data;

    // alors
    assert.deepEqual(reading.action, { type: "lire_document", dossierId, documentType: null });
    assert.equal(await calls(), before);
    const [, , broker, assistant] = await messages(chatId);
    assert.equal(broker.role, "courtier");
    assert.equal(assistant.actionStatus, "proposed");

    // quand : l'app a enregistré ce que le courtier a coché
    const { "client.email": email } = completeAutoData();
    await call("dossiers-sauvegarder", token, { dossierId, patch: { "client.email": email ?? "ana@test.fr" } });
    const next = (await finish(reading, "done")).data;

    // alors
    assert.match(next.text, /Il me faut encore/);
    assert.doesNotMatch(next.text, /Email/);
  });
});

describe("Demande hors de la liste", () => {
  it("doit répondre qu'il ne peut pas aider, sans action", async () => {
    // étant donné
    ia.setReplies({ "quel temps fait-il ?": { type: "hors_sujet" } });

    // quand
    const { data } = await send("quel temps fait-il ?");

    // alors
    assert.equal(data.action, null);
    assert.match(data.text, /Je ne peux pas vous aider/);
  });
});

describe("Conversations privées", () => {
  it("doit refuser à l'admin du cabinet d'écrire dans la conversation d'un courtier", async () => {
    // étant donné
    ia.setReplies(HELLO);
    const { chatId } = (await send("bonjour")).data;

    // quand
    const refused = await send("montre-moi", chatId, adminToken);

    // alors
    assert.equal(refused.error?.status, "NOT_FOUND");
    assert.equal((await messages(chatId)).length, 2);
  });

  it("doit refuser un message vide ou trop long, sans créer de conversation", async () => {
    // étant donné
    const chats = chatDoc("x").parent;
    const before = (await chats.get()).size;

    // alors
    assert.equal((await send("   ")).error?.status, "INVALID_ARGUMENT");
    assert.equal((await send("a".repeat(4001))).error?.status, "INVALID_ARGUMENT");
    assert.equal((await chats.get()).size, before);
  });
});

describe("IA indisponible ou quota atteint", () => {
  it("doit garder le message du courtier, rendre l'appel, et répondre quand il est renvoyé", async () => {
    // étant donné
    const before = await calls();
    ia.setReplies({ "assurance auto pour Hugo Petit": { status: 503 } });

    // quand
    const failed = await send("assurance auto pour Hugo Petit");

    // alors
    assert.equal(failed.error?.status, "UNAVAILABLE");
    assert.match(failed.error.message, /message est conservé/);
    const { reason, chatId, messageId } = failed.error.details;
    assert.equal(reason, "ia_upstream");
    const [kept] = await messages(chatId);
    assert.equal(kept.text, "assurance auto pour Hugo Petit");
    assert.equal(kept.failure, "ia_upstream");
    assert.equal(await calls(), before);

    // quand : l'IA revient
    ia.setReplies({ "assurance auto pour Hugo Petit": SEARCH });
    const retried = await call("chat-envoyer", token, { chatId, messageId });

    // alors : une réponse, sans doublon du message
    assert.equal(retried.data.action.type, "chercher_client");
    const all = await messages(chatId);
    assert.deepEqual(
      all.map(m => [m.role, m.failure ?? null]),
      [
        ["courtier", null],
        ["assistant", null],
      ],
    );
    const twice = await call("chat-envoyer", token, { chatId, messageId });
    assert.equal(twice.error?.details?.reason, "already_answered");
  });

  it("doit garder le message et dire que le quota du cabinet est atteint", async () => {
    // étant donné
    const cabinet = db.doc(`ci_cabinets/${cabinetId}`);
    const limit = (await cabinet.get()).get("limits.appelsIaParMois");
    await cabinet.update({ "limits.appelsIaParMois": await calls() });
    const received = ia.requests.length;

    // quand
    const refused = await send("bonjour");
    await cabinet.update({ "limits.appelsIaParMois": limit });

    // alors
    assert.equal(refused.error?.status, "RESOURCE_EXHAUSTED");
    assert.equal(refused.error.details.reason, "ia_quota");
    assert.equal((await messages(refused.error.details.chatId))[0].text, "bonjour");
    assert.equal(ia.requests.length, received);
  });
});

describe("Suppression après 3 mois", () => {
  it("doit supprimer la conversation expirée et ses messages, pas les autres ni les dossiers", async () => {
    // étant donné
    ia.setReplies(HELLO);
    const [old, recent] = [(await send("bonjour")).data.chatId, (await send("bonjour")).data.chatId];
    await chatDoc(old).update({ expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() - 1000) });
    const dossiers = await count("ci_dossiers");

    // quand
    const deleted = await deleteExpiredChats();

    // alors
    assert.equal(deleted, 1);
    assert.equal((await chatDoc(old).get()).exists, false);
    assert.equal((await messages(old)).length, 0);
    assert.equal((await messages(recent)).length, 2);
    assert.equal(await count("ci_dossiers"), dossiers);
  });
});
