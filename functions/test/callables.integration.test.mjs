// Tests d'intégration des Cloud Functions dans les emulators (auth + firestore + functions) :
// appareil unique, journal d'audit, réinitialisation avec quota, délai de grâce, cabinet désactivé et scripts ops.
// Lancer avec : npm run test:integration
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { createCabinet } = require("../lib/core/cabinet.utils.js");
const { setCabinetClaims } = require("../lib/core/auth.utils.js");
const functionsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PROJECT = "demo-courtier-intelligent";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FUNCTIONS = process.env.CALLABLES_HOST ?? "127.0.0.1:5001";
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST;
const PASSWORD = "motdepasse-de-test";
const DEVICE_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const DEVICE_B = "bbbbbbbb-bbbbbb-bbbb-bbbb-bbbbbbbbbbbb";

admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Connexion par mot de passe : un nouveau jeton, avec un nouvel auth_time (en secondes). */
async function signIn(email) {
  const response = await fetch(
    `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }),
    },
  );
  return (await response.json()).idToken;
}

/** Appelle une callable ; renvoie { data } ou { error: { status, message, details } }. */
async function call(name, token, data = {}) {
  const response = await fetch(`http://${FUNCTIONS}/${PROJECT}/europe-west3/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ data }),
  });
  const body = await response.json();
  return body.error ? { error: body.error } : { data: body.result };
}

/** L'auth_time (en secondes) d'un jeton. */
const authTimeOf = token => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).auth_time;

/** Deux connexions par mot de passe dans la même seconde : deux jetons au même auth_time. */
async function signInTwiceInSameSecond(email) {
  for (;;) {
    const first = await signIn(email);
    const second = await signIn(email);
    if (authTimeOf(first) === authTimeOf(second)) return [first, second];
  }
}

/** Lit le cabinet avec le jeton d'un membre, à travers les règles Firestore : rend le statut HTTP (200 ou 403). */
async function readCabinet(token) {
  const response = await fetch(
    `http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/ci_cabinets/${cabinetId}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  return response.status;
}

const ouvrir = (token, deviceId) =>
  call("sessions-ouvrir", token, { deviceId, appareil: `Chrome · ${deviceId.substring(0, 1)}` });
const ops = (script, ...args) =>
  execFileSync("node", [path.join(functionsDir, `lib/ops/${script}.js`), "--emulator", ...args], { encoding: "utf8" });
const auditTypes = async (cabinetId, uid) => {
  const snapshot = await db.collection(`ci_cabinets/${cabinetId}/ci_auditLog`).where("uid", "==", uid).get();
  return snapshot.docs.map(d => d.get("type")).sort();
};

let cabinetId;
let adminUid;
let courtierUid;

before(async () => {
  ops("seed-catalog");
  const owner = await admin.auth().createUser({ email: "admin@test.fr", password: PASSWORD });
  const courtier = await admin.auth().createUser({ email: "courtier@test.fr", password: PASSWORD });
  adminUid = owner.uid;
  courtierUid = courtier.uid;
  cabinetId = await createCabinet({ name: "Cabinet Test", orias: null, ownerUid: adminUid, planId: "essentiel" });
  await db
    .doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`)
    .set({ email: "courtier@test.fr", role: "courtier", status: "active" });
  await setCabinetClaims(courtierUid, cabinetId, "courtier");
});

describe("Création du cabinet avec son offre", () => {
  it("doit appliquer les limites de l'offre « essentiel »", async () => {
    // alors
    const cabinet = (await db.doc(`ci_cabinets/${cabinetId}`).get()).data();
    assert.equal(cabinet.planId, "essentiel");
    assert.deepEqual(cabinet.limits, {
      maxUtilisateurs: 3,
      resetsAppareilParMois: 2,
      appelsIaParMois: 10000,
      appelsPlaqueParMois: 100,
      maxAppareilsParUtilisateur: 1,
      delaiGraceJours: 14,
    });
  });

  it("doit ne cocher aucun extranet : le cabinet les choisit avant de tarifer (D-09)", async () => {
    // alors
    assert.deepEqual((await db.doc(`ci_cabinets/${cabinetId}`).get()).get("insurersByProduct"), {});
  });
});

describe("Inscription : creerMonCabinet et accepterInvitation", () => {
  describe("étant donné un compte sans cabinet, à l'email non vérifié", () => {
    before(async () => {
      await admin.auth().createUser({ email: "inscription@test.fr", password: PASSWORD });
    });

    it("doit refuser de créer un cabinet", async () => {
      // quand
      const unverified = await call("cabinets-creerMonCabinet", await signIn("inscription@test.fr"), {
        name: "Nouveau",
      });

      // alors
      assert.equal(unverified.error?.details?.reason, "email_not_verified");
    });

    it("doit ne créer qu'un seul cabinet par compte quand l'email est vérifié", async () => {
      // étant donné
      const user = await admin.auth().getUserByEmail("inscription@test.fr");
      await admin.auth().updateUser(user.uid, { emailVerified: true });
      const token = await signIn("inscription@test.fr");

      // quand
      const [first, second] = await Promise.all([
        call("cabinets-creerMonCabinet", token, { name: "Nouveau" }),
        call("cabinets-creerMonCabinet", token, { name: "Doublon" }),
      ]);

      // alors
      assert.equal(
        [first, second].filter(r => r.data?.cabinetId).length,
        1,
        "deux appels simultanés : un seul cabinet",
      );

      // quand
      const again = await call("cabinets-creerMonCabinet", token, { name: "Encore" });

      // alors
      assert.ok(again.error, "déjà rattaché");
    });
  });

  it("doit accepter une nouvelle inscription quand un compte supprimé, de même adresse, a laissé son adhésion", async () => {
    // étant donné
    // Ancien compte supprimé de Firebase Auth : sa fiche de membre est restée dans son cabinet.
    await db
      .doc("ci_cabinets/cabinet-abandonne/ci_members/compte-supprime")
      .set({ email: "reinscription@test.fr", role: "admin", status: "active" });
    await admin.auth().createUser({ email: "reinscription@test.fr", password: PASSWORD, emailVerified: true });

    // quand
    const result = await call("cabinets-creerMonCabinet", await signIn("reinscription@test.fr"), {
      name: "Nouveau départ",
    });

    // alors
    assert.ok(result.data?.cabinetId, JSON.stringify(result.error));
  });

  it("doit refuser d'accepter une invitation quand l'email n'est pas vérifié", async () => {
    // étant donné
    await db.doc(`ci_cabinets/${cabinetId}/ci_invitations/inv-1`).set({
      email: "invite@test.fr",
      role: "courtier",
      status: "pending",
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 86400000),
    });
    await admin.auth().createUser({ email: "invite@test.fr", password: PASSWORD });

    // quand
    const refused = await call("equipe-accepterInvitation", await signIn("invite@test.fr"), {
      cabinetId,
      invitationId: "inv-1",
    });

    // alors
    assert.equal(refused.error?.details?.reason, "email_not_verified");
  });

  describe("étant donné une invitation en attente pour un compte qui vient de créer son propre cabinet", () => {
    let uid;
    let tokenBefore;
    const invitation = () => db.doc(`ci_cabinets/${cabinetId}/ci_invitations/inv-membre`);
    const accepter = token =>
      call("equipe-accepterInvitation", token, { cabinetId, invitationId: "inv-membre" });
    const assertNotJoined = async () => {
      assert.equal((await invitation().get()).get("status"), "pending");
      assert.equal((await db.doc(`ci_cabinets/${cabinetId}/ci_members/${uid}`).get()).exists, false);
    };

    before(async () => {
      const user = await admin
        .auth()
        .createUser({ email: "deja-membre@test.fr", password: PASSWORD, emailVerified: true });
      uid = user.uid;
      tokenBefore = await signIn("deja-membre@test.fr");
      const created = await call("cabinets-creerMonCabinet", tokenBefore, { name: "Son cabinet" });
      assert.ok(created.data?.cabinetId, JSON.stringify(created.error));
      await invitation().set({
        email: "deja-membre@test.fr",
        role: "courtier",
        status: "pending",
        expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 86400000),
      });
    });

    // Une invitation en attente occupe une place : la retirer pour les tests suivants.
    after(() => invitation().delete());

    it("doit refuser l'invitation", async () => {
      // quand
      const refused = await accepter(await signIn("deja-membre@test.fr"));

      // alors
      assert.equal(refused.error?.status, "FAILED_PRECONDITION");
      assert.match(refused.error.message, /déjà rattaché à un cabinet/);
      await assertNotJoined();
    });

    it("doit refuser l'invitation quand le jeton date d'avant la création de son cabinet", async () => {
      // quand
      const refused = await accepter(tokenBefore);

      // alors
      assert.equal(refused.error?.details?.reason, "already_member");
      await assertNotJoined();
    });
  });
});

describe("Un compte, une session à la fois", () => {
  it("doit ouvrir la session, et la tracer, quand le membre se connecte", async () => {
    // quand
    const result = await ouvrir(await signIn("courtier@test.fr"), DEVICE_A);

    // alors
    assert.deepEqual(result.data, { success: true });
    const member = (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).data();
    assert.equal(member.session.id, DEVICE_A);
    assert.deepEqual(await auditTypes(cabinetId, courtierUid), ["connexion"]);
  });

  it("doit refuser un autre appareil, et tracer le refus, quand la session est encore active", async () => {
    // étant donné
    await sleep(1100); // auth_time est en secondes

    // quand
    const result = await ouvrir(await signIn("courtier@test.fr"), DEVICE_B);

    // alors
    assert.equal(result.error?.status, "PERMISSION_DENIED");
    assert.equal(result.error.details?.reason, "session_active");
    assert.ok((await auditTypes(cabinetId, courtierUid)).includes("connexion_refusee_session_active"));
    // La session active ne change pas.
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id"),
      DEVICE_A,
    );
  });

  it("doit accepter un autre appareil quand la session est fermée", async () => {
    // étant donné
    const tokenA = await signIn("courtier@test.fr");
    await ouvrir(tokenA, DEVICE_A);
    assert.deepEqual((await call("sessions-fermer", tokenA)).data, { success: true });
    await sleep(1100); // auth_time est en secondes

    // quand
    const result = await ouvrir(await signIn("courtier@test.fr"), DEVICE_B);

    // alors
    assert.deepEqual(result.data, { success: true });
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id"),
      DEVICE_B,
    );
  });

  it("doit accepter un autre appareil quand la session ne donne plus signe de vie (navigateur fermé)", async () => {
    // étant donné
    await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).update({
      "session.lastSeen": admin.firestore.Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
    });
    await sleep(1100);

    // quand
    const result = await ouvrir(await signIn("courtier@test.fr"), DEVICE_A);

    // alors
    assert.deepEqual(result.data, { success: true });
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id"),
      DEVICE_A,
    );
  });

  describe("étant donné une session ouverte sur un appareil, et un second appareil connecté dans la même seconde", () => {
    let tokenA;
    let tokenB;

    beforeEach(async () => {
      await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).update({
        "session.lastSeen": admin.firestore.Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
      });
      [tokenA, tokenB] = await signInTwiceInSameSecond("courtier@test.fr");
      assert.deepEqual((await ouvrir(tokenA, DEVICE_A)).data, { success: true });
    });

    it("doit refuser le second appareil", async () => {
      // quand
      const result = await ouvrir(tokenB, DEVICE_B);

      // alors
      assert.equal(result.error?.status, "PERMISSION_DENIED");
      assert.equal(result.error.details?.reason, "session_active");
    });

    it("doit retirer aux deux appareils l'accès aux données et aux functions", async () => {
      // quand
      await ouvrir(tokenB, DEVICE_B);

      // alors
      for (const token of [tokenA, tokenB]) {
        assert.equal(await readCabinet(token), 403);
        assert.equal((await call("dossiers-creer", token)).error?.details?.reason, "session_closed");
      }
      assert.ok((await auditTypes(cabinetId, courtierUid)).includes("connexion_refusee_session_active"));
    });

    it("doit rendre l'accès au premier appareil, et pas au second, quand le premier se reconnecte", async () => {
      // étant donné
      await ouvrir(tokenB, DEVICE_B);
      await sleep(1100); // auth_time est en secondes

      // quand
      const newTokenA = await signIn("courtier@test.fr");
      assert.deepEqual((await ouvrir(newTokenA, DEVICE_A)).data, { success: true });

      // alors
      assert.equal(await readCabinet(newTokenA), 200);
      assert.equal(await readCabinet(tokenB), 403);
    });
  });

  it("doit garder la session, sans nouvelle entrée « connexion » au journal, quand le membre recharge la page sur le même appareil", async () => {
    // étant donné
    await sleep(1100); // auth_time est en secondes : une connexion distincte des tests précédents
    const token = await signIn("courtier@test.fr");
    await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).update({
      "session.lastSeen": admin.firestore.Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
    });
    assert.deepEqual((await ouvrir(token, DEVICE_A)).data, { success: true });
    const connexions = (await auditTypes(cabinetId, courtierUid)).filter(type => type === "connexion").length;

    // quand
    const result = await ouvrir(token, DEVICE_A);

    // alors
    assert.deepEqual(result.data, { success: true });
    assert.equal(
      (await auditTypes(cabinetId, courtierUid)).filter(type => type === "connexion").length,
      connexions,
    );
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.authTime"),
      authTimeOf(token),
    );
  });

  it("doit couper aussitôt la connexion précédente quand le membre se reconnecte sur le même appareil", async () => {
    // étant donné
    const oldToken = await signIn("admin@test.fr");
    assert.deepEqual((await ouvrir(oldToken, DEVICE_A)).data, { success: true });
    await sleep(1100); // auth_time est en secondes

    // quand
    const newToken = await signIn("admin@test.fr");
    assert.deepEqual((await ouvrir(newToken, DEVICE_A)).data, { success: true });

    // alors
    const oldCall = await call("equipe-annulerInvitation", oldToken, { invitationId: "x" });
    assert.equal(oldCall.error?.status, "PERMISSION_DENIED", "l'ancienne connexion doit être refusée");
    const newCall = await call("equipe-annulerInvitation", newToken, { invitationId: "x" });
    assert.equal(newCall.error?.status, "NOT_FOUND", "la nouvelle connexion passe (invitation inexistante)");
  });
});

describe("Réinitialisation de l’appareil par un admin", () => {
  let adminToken;
  before(async () => {
    await sleep(1100);
    adminToken = await signIn("admin@test.fr");
    await ouvrir(adminToken, DEVICE_A);
  });

  it("doit refuser à un courtier de réinitialiser l'appareil d'un collègue", async () => {
    // étant donné
    const courtierToken = await signIn("courtier@test.fr");
    await ouvrir(courtierToken, DEVICE_A);

    // quand
    const result = await call("equipe-reinitialiserAppareil", courtierToken, { uid: adminUid });

    // alors
    assert.equal(result.error?.status, "PERMISSION_DENIED");
  });

  it("doit refuser à un admin de réinitialiser son propre appareil", async () => {
    // quand
    const result = await call("equipe-reinitialiserAppareil", adminToken, { uid: adminUid });

    // alors
    assert.equal(result.error?.status, "PERMISSION_DENIED");
  });

  it("doit fermer la session de l'ancien appareil, puis en accepter un autre, quand l'admin réinitialise l'appareil", async () => {
    // étant donné
    const oldCourtierToken = await signIn("courtier@test.fr");
    await ouvrir(oldCourtierToken, DEVICE_A);

    // quand
    const reset = await call("equipe-reinitialiserAppareil", adminToken, { uid: courtierUid });

    // alors
    assert.deepEqual(reset.data, { success: true, remaining: 1 });
    assert.ok((await auditTypes(cabinetId, courtierUid)).includes("appareil_reinitialise"));
    const member = (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).data();
    assert.equal(member.device, undefined);
    assert.equal(member.session, undefined);

    // quand
    const result = await ouvrir(await signIn("courtier@test.fr"), DEVICE_B);

    // alors
    assert.deepEqual(result.data, { success: true });
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id"),
      DEVICE_B,
    );
  });

  it("doit refuser la réinitialisation, et tracer le refus, quand le quota mensuel de l'offre est atteint", async () => {
    // étant donné
    assert.equal((await call("equipe-reinitialiserAppareil", adminToken, { uid: courtierUid })).data?.remaining, 0);
    await ouvrir(await signIn("courtier@test.fr"), DEVICE_A);
    const sessionBefore = (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id");

    // quand
    const refused = await call("equipe-reinitialiserAppareil", adminToken, { uid: courtierUid });

    // alors
    assert.equal(refused.error?.status, "RESOURCE_EXHAUSTED");
    assert.equal(refused.error.details?.reason, "device_reset_quota");
    assert.ok((await auditTypes(cabinetId, courtierUid)).includes("reinitialisation_refusee_quota"));
    // La session n'a pas été fermée.
    assert.equal(
      (await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).get()).get("session.id"),
      sessionBefore,
    );
  });

  it("doit repartir d'un quota entier quand le mois change", async () => {
    // étant donné
    await db.doc(`ci_cabinets/${cabinetId}`).update({ "deviceResets.month": "2000-01" });

    // quand
    const reset = await call("equipe-reinitialiserAppareil", adminToken, { uid: courtierUid });

    // alors
    assert.equal(reset.data?.remaining, 1);
  });
});

describe("Baisse d’offre : délai de grâce", () => {
  it("doit passer de 3 à 6 sièges, sans redéploiement, quand set-plan relève la limite", async () => {
    // quand
    ops("set-plan", "--cabinet", cabinetId, "--plan", "essentiel", "--max-utilisateurs", "6");

    // alors
    assert.deepEqual((await db.doc(`ci_cabinets/${cabinetId}`).get()).get("limits"), {
      maxUtilisateurs: 6,
      resetsAppareilParMois: 2,
      appelsIaParMois: 10000,
      appelsPlaqueParMois: 100,
      maxAppareilsParUtilisateur: 1,
      delaiGraceJours: 14,
    });
  });

  it("doit ouvrir le délai de grâce et bloquer les invitations quand les membres actifs dépassent la limite, puis le fermer quand un membre est désactivé", async () => {
    // quand
    ops("set-plan", "--cabinet", cabinetId, "--plan", "essentiel", "--clear-overrides", "--max-utilisateurs", "1");

    // alors
    const cabinet = await db.doc(`ci_cabinets/${cabinetId}`).get();
    assert.equal(cabinet.get("limits.maxUtilisateurs"), 1);
    assert.ok(cabinet.get("graceEndsAt").toMillis() > Date.now());

    // quand
    const adminToken = await signIn("admin@test.fr");
    await ouvrir(adminToken, DEVICE_A);
    const invite = await call("equipe-inviter", adminToken, {
      email: "nouveau@test.fr",
      role: "courtier",
      appUrl: "http://localhost:4200",
    });

    // alors
    // Invitations bloquées : plus aucune place.
    assert.equal(invite.error?.status, "RESOURCE_EXHAUSTED");

    // quand
    const disabled = await call("equipe-activerMembre", adminToken, { uid: courtierUid, status: "disabled" });

    // alors
    assert.deepEqual(disabled.data, { success: true });
    assert.equal((await db.doc(`ci_cabinets/${cabinetId}`).get()).get("graceEndsAt"), undefined);
  });

  it("doit ne laisser l'accès qu'à l'admin quand le délai de grâce est dépassé", async () => {
    // étant donné
    ops("set-plan", "--cabinet", cabinetId, "--plan", "essentiel", "--max-utilisateurs", "3");
    const adminToken = await signIn("admin@test.fr");
    await ouvrir(adminToken, DEVICE_A);
    assert.deepEqual((await call("equipe-activerMembre", adminToken, { uid: courtierUid, status: "active" })).data, {
      success: true,
    });
    await db
      .doc(`ci_cabinets/${cabinetId}`)
      .update({ graceEndsAt: admin.firestore.Timestamp.fromMillis(Date.now() - 1000) });

    // quand
    const courtierToken = await signIn("courtier@test.fr");
    const refused = await ouvrir(courtierToken, DEVICE_A);
    const accepted = await ouvrir(await signIn("admin@test.fr"), DEVICE_A);

    // alors
    assert.equal(refused.error?.status, "PERMISSION_DENIED");
    assert.match(refused.error.message, /administrateurs/);
    assert.deepEqual(accepted.data, { success: true });

    // Remise en état pour les tests suivants.
    await db.doc(`ci_cabinets/${cabinetId}`).update({ graceEndsAt: admin.firestore.FieldValue.delete() });
  });
});

describe("Cabinet désactivé (script set-cabinet-status)", () => {
  it("doit refuser l'ouverture de session quand le cabinet est désactivé, puis l'accepter quand il est réactivé", async () => {
    // quand
    ops("set-cabinet-status", "--cabinet", cabinetId, "--status", "disabled");
    const refused = await ouvrir(await signIn("admin@test.fr"), DEVICE_A);

    // alors
    assert.equal(refused.error?.status, "PERMISSION_DENIED");
    assert.match(refused.error.message, /désactivé/);

    // quand
    ops("set-cabinet-status", "--cabinet", cabinetId, "--status", "active");
    const accepted = await ouvrir(await signIn("admin@test.fr"), DEVICE_A);

    // alors
    assert.deepEqual(accepted.data, { success: true });
  });
});
