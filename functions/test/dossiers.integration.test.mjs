// Tests d'intégration des functions dossiers-* dans les emulators : création et référence, sauvegarde du brouillon,
// complétude, machine à états, historique et assignation.
// Lancer avec : npm run test:integration
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { call, completeAutoData, DEVICE_A, ops, ouvrir, PASSWORD, signIn } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { createCabinet } = require("../lib/core/cabinet.utils.js");
const { setCabinetClaims } = require("../lib/core/auth.utils.js");

admin.initializeApp({ projectId: "demo-courtier-intelligent" });
const db = admin.firestore();
const year = new Date().getUTCFullYear();

let cabinetId;
let adminUid;
let courtierUid;
let adminToken;
let courtierToken;

const events = async dossierId => {
  const snapshot = await db.collection(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_events`).get();
  return snapshot.docs.map(d => d.data()).sort((a, b) => a.at.toMillis() - b.at.toMillis());
};
const dossier = async dossierId => (await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}`).get()).data();
const creer = (token = adminToken, assureId = "assure-1") =>
  call("dossiers-creer", token, { assureId, productId: "auto" });

before(async () => {
  ops("seed-catalog");
  const owner = await admin.auth().createUser({ email: "admin-dossiers@test.fr", password: PASSWORD });
  const courtier = await admin.auth().createUser({ email: "courtier-dossiers@test.fr", password: PASSWORD });
  adminUid = owner.uid;
  courtierUid = courtier.uid;
  cabinetId = await createCabinet({ name: "Cabinet Dossiers", orias: null, ownerUid: adminUid, planId: "cabinet" });
  await db
    .doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`)
    .set({ email: "courtier-dossiers@test.fr", role: "courtier", status: "active" });
  await setCabinetClaims(courtierUid, cabinetId, "courtier");
  await db.doc(`ci_cabinets/${cabinetId}/ci_assures/assure-1`).set({
    type: "particulier",
    firstName: "Jean",
    lastName: "Dupont",
    email: "jean@example.fr",
    birthDate: "1985-03-12",
    phone: null,
    address: { street: "1 rue de la Paix", postalCode: "75002", city: "Paris", country: "FR" },
  });
  adminToken = await signIn("admin-dossiers@test.fr");
  courtierToken = await signIn("courtier-dossiers@test.fr");
  await ouvrir(adminToken, DEVICE_A);
  await ouvrir(courtierToken, DEVICE_A);
});

describe("Création et référence", () => {
  it("doit créer un brouillon assigné au créateur, avec la référence AAAA-000001 et les infos de l'assuré", async () => {
    // quand
    const result = await creer();

    // alors
    assert.equal(result.data.reference, `${year}-000001`);
    const created = await dossier(result.data.dossierId);
    assert.equal(created.status, "brouillon");
    assert.equal(created.assignedTo, adminUid);
    assert.equal(created.productId, "auto");
    assert.equal(created.data["client.lastName"], "Dupont");
    assert.equal(created.data["client.address.postalCode"], "75002");
    assert.equal(created.data["client.phone"], undefined, "un champ vide de l’assuré n’est pas repris");
    assert.equal(created.completeness.ok, false);
    assert.ok(created.completeness.missing.includes("vehicle.registration"));
    assert.ok(!created.completeness.missing.includes("client.lastName"));
    assert.deepEqual(created.draft, { sectionIndex: 0 });
    assert.deepEqual(
      (await events(result.data.dossierId)).map(e => e.type),
      ["created"],
    );
  });

  it("doit numéroter sans doublon, même quand les créations sont simultanées", async () => {
    // quand
    const results = await Promise.all(Array.from({ length: 5 }, () => creer(courtierToken)));

    // alors
    const references = results.map(r => r.data.reference);
    assert.equal(new Set(references).size, 5, references.join(", "));
    assert.ok(references.every(r => /^\d{4}-\d{6}$/.test(r)));
    const numbers = references.map(r => Number(r.slice(5))).sort((a, b) => a - b);
    assert.deepEqual(numbers, [2, 3, 4, 5, 6]);
  });

  it("doit refuser un assuré inconnu", async () => {
    // quand
    const unknownAssure = await creer(adminToken, "inexistant");

    // alors
    assert.equal(unknownAssure.error?.status, "NOT_FOUND");
  });

  it("doit refuser un produit inconnu", async () => {
    // quand
    const unknownProduct = await call("dossiers-creer", adminToken, { assureId: "assure-1", productId: "habitation" });

    // alors
    assert.equal(unknownProduct.error?.status, "NOT_FOUND");
  });

  it("doit refuser un produit que le cabinet n'a pas activé, puis l'accepter quand il l'active", async () => {
    // étant donné
    await db.doc(`ci_cabinets/${cabinetId}`).update({ enabledProducts: ["moto"] });

    // quand
    const refused = await creer();

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");

    // quand
    await db.doc(`ci_cabinets/${cabinetId}`).update({ enabledProducts: ["auto"] });
    const accepted = await creer();

    // alors
    assert.ok(accepted.data?.dossierId);
  });
});

describe("Sauvegarde automatique du brouillon", () => {
  let dossierId;
  const attempt = patch => call("dossiers-sauvegarder", adminToken, { dossierId, patch });

  before(async () => {
    dossierId = (await creer()).data.dossierId;
  });

  it("doit enregistrer les réponses, recalculer la complétude et mémoriser la section", async () => {
    // étant donné
    const before = await dossier(dossierId);

    // quand
    const result = await call("dossiers-sauvegarder", adminToken, {
      dossierId,
      patch: { "vehicle.brand": "Renault", "vehicle.vehicleValue": 0, "vehicle.version": null },
      sectionIndex: 2,
    });

    // alors
    assert.equal(result.data.status, "brouillon");
    const saved = await dossier(dossierId);
    assert.equal(saved.data["vehicle.brand"], "Renault");
    assert.equal(saved.data["vehicle.vehicleValue"], 0, "0 est une réponse");
    assert.equal(saved.data["vehicle.version"], null, "null est conservé");
    assert.equal(saved.data["client.lastName"], "Dupont", "les autres réponses sont conservées");
    assert.deepEqual(saved.draft, { sectionIndex: 2 });
    // Une seule réponse obligatoire de plus : la marque (socle). La valeur du véhicule (0) n'est pas obligatoire.
    assert.equal(saved.completeness.missing.length, before.completeness.missing.length - 1);
    assert.deepEqual(
      (await events(dossierId)).map(e => e.type),
      ["created"],
      "la sauvegarde automatique ne pollue pas l’historique",
    );
  });

  it("doit refuser un champ inconnu du modèle canonique", async () => {
    // alors
    assert.equal((await attempt({ "client.inconnu": "x" })).error?.status, "INVALID_ARGUMENT");
  });

  it("doit refuser un champ canonique absent du questionnaire", async () => {
    // alors
    assert.equal(
      (await attempt({ "driver.phone": "0600000000" })).error?.status,
      "INVALID_ARGUMENT",
      "canonique mais absent du questionnaire",
    );
  });

  it("doit refuser une réponse d'un mauvais type", async () => {
    // alors
    assert.equal((await attempt({ "vehicle.fiscalPower": "cinq" })).error?.status, "INVALID_ARGUMENT");
  });

  it("doit refuser une réponse hors des choix proposés", async () => {
    // alors
    assert.equal((await attempt({ "vehicle.usage": "spatial" })).error?.status, "INVALID_ARGUMENT");
  });

  it("doit refuser un antécédent sans son niveau de connaissance", async () => {
    // alors
    assert.equal(
      (await attempt({ "insuranceHistory.claimsCount": 3 })).error?.status,
      "INVALID_ARGUMENT",
      "niveau de connaissance requis",
    );
  });

  it("doit tracer la modification dans l'historique quand elle est explicite", async () => {
    // quand
    await call("dossiers-sauvegarder", adminToken, { dossierId, patch: { "vehicle.model": "Clio" }, event: true });

    // alors
    const types = (await events(dossierId)).map(e => e.type);
    assert.deepEqual(types, ["created", "data_updated"]);
  });
});

describe("Complétude et machine à états", () => {
  let dossierId;
  before(async () => {
    dossierId = (await creer()).data.dossierId;
  });

  it("doit bloquer le statut « complet » quand il manque un champ obligatoire", async () => {
    // quand
    const refused = await call("dossiers-changerStatut", adminToken, { dossierId, status: "complet" });

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");
    assert.equal(refused.error.details?.reason, "incomplete");
    assert.ok(refused.error.details.missing.includes("vehicle.registration"));
    assert.equal((await dossier(dossierId)).status, "brouillon");
  });

  it("doit refuser une transition interdite", async () => {
    // quand
    const refused = await call("dossiers-changerStatut", adminToken, { dossierId, status: "tarification" });

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");
    assert.equal(refused.error.details?.reason, "invalid_transition");
  });

  it("doit refuser un statut inconnu", async () => {
    // quand
    const refused = await call("dossiers-changerStatut", adminToken, { dossierId, status: "nimporte" });

    // alors
    assert.equal(refused.error?.status, "INVALID_ARGUMENT");
  });

  it("doit passer en « complet », et le tracer, quand tout est renseigné", async () => {
    // quand
    await call("dossiers-sauvegarder", adminToken, { dossierId, patch: completeAutoData() });

    // alors
    assert.deepEqual((await dossier(dossierId)).completeness, { ok: true, missing: [] });

    // quand
    const result = await call("dossiers-changerStatut", adminToken, { dossierId, status: "complet" });

    // alors
    assert.deepEqual(result.data, { status: "complet" });
    const last = (await events(dossierId)).at(-1);
    assert.equal(last.type, "status_changed");
    assert.deepEqual(last.data, { from: "brouillon", to: "complet" });
  });

  it("doit repasser un dossier « complet » en brouillon quand il perd une information obligatoire", async () => {
    // quand
    const result = await call("dossiers-sauvegarder", adminToken, { dossierId, patch: { "vehicle.registration": "" } });

    // alors
    assert.equal(result.data.status, "brouillon");
    assert.equal((await dossier(dossierId)).status, "brouillon");
    const last = (await events(dossierId)).at(-1);
    assert.deepEqual(last.data, { from: "complet", to: "brouillon", automatic: true });
  });

  it("doit ne poser « sans suite » que par classerSansSuite", async () => {
    // quand
    const viaStatus = await call("dossiers-changerStatut", adminToken, { dossierId, status: "sans_suite" });

    // alors
    assert.equal(viaStatus.error?.details?.reason, "use_sans_suite");
  });

  it("doit refuser de classer sans suite quand le motif manque", async () => {
    // quand
    const refused = await call("dossiers-classerSansSuite", adminToken, { dossierId });

    // alors
    assert.equal(refused.error?.status, "INVALID_ARGUMENT");
  });

  it("doit classer le dossier sans suite avec son motif, puis refuser toute transition", async () => {
    // quand
    const result = await call("dossiers-classerSansSuite", adminToken, { dossierId, motif: "Client injoignable" });

    // alors
    assert.deepEqual(result.data, { status: "sans_suite", cancelledJobs: 0 });
    const closed = await dossier(dossierId);
    assert.equal(closed.status, "sans_suite");
    assert.equal(closed.outcome.result, "sans_suite");
    assert.equal(closed.outcome.motif, "Client injoignable");

    // quand
    const closedAgain = await call("dossiers-classerSansSuite", adminToken, { dossierId, motif: "encore" });
    const reopened = await call("dossiers-changerStatut", adminToken, { dossierId, status: "complet" });

    // alors
    assert.equal(closedAgain.error?.details?.reason, "invalid_transition");
    assert.equal(reopened.error?.details?.reason, "invalid_transition");
  });
});

describe("Assignation", () => {
  let dossierId;
  before(async () => {
    dossierId = (await creer(adminToken)).data.dossierId;
  });

  it("doit refuser à un courtier de réassigner le dossier d'un autre", async () => {
    // quand
    const refused = await call("dossiers-assigner", courtierToken, { dossierId, uid: courtierUid });

    // alors
    assert.equal(refused.error?.status, "PERMISSION_DENIED");
  });

  it("doit laisser l'admin assigner le dossier à un courtier, puis ce courtier le réassigner, avec trace", async () => {
    // quand
    const byAdmin = await call("dossiers-assigner", adminToken, { dossierId, uid: courtierUid });

    // alors
    assert.deepEqual(byAdmin.data, { success: true });
    assert.equal((await dossier(dossierId)).assignedTo, courtierUid);

    // quand
    const byCourtier = await call("dossiers-assigner", courtierToken, { dossierId, uid: adminUid });

    // alors
    assert.deepEqual(byCourtier.data, { success: true });
    const assigned = (await events(dossierId)).filter(e => e.type === "assigned");
    assert.deepEqual(
      assigned.map(e => e.data),
      [
        { from: adminUid, to: courtierUid },
        { from: courtierUid, to: adminUid },
      ],
    );
  });

  it("doit refuser une personne étrangère au cabinet", async () => {
    // quand
    const refused = await call("dossiers-assigner", adminToken, { dossierId, uid: "inconnu" });

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");
  });

  it("doit refuser un membre désactivé", async () => {
    // étant donné
    await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).update({ status: "disabled" });

    // quand
    const refused = await call("dossiers-assigner", adminToken, { dossierId, uid: courtierUid });

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");

    // Remise en état pour les tests suivants.
    await db.doc(`ci_cabinets/${cabinetId}/ci_members/${courtierUid}`).update({ status: "active" });
  });

  it("doit ne rien tracer quand le dossier est déjà assigné à cette personne", async () => {
    // étant donné
    const before = (await events(dossierId)).length;

    // quand
    await call("dossiers-assigner", adminToken, { dossierId, uid: adminUid });

    // alors
    assert.equal((await events(dossierId)).length, before);
  });
});

describe("Création de client (assures-creer)", () => {
  const fiche = extra => ({
    type: "pro",
    firstName: "Jeanne",
    lastName: "Martin",
    companyName: "Martin SARL",
    ...extra,
  });

  it("doit créer le client, puis bloquer un doublon de SIRET ou d’email hors corbeille", async () => {
    // quand
    const created = await call(
      "assures-creer",
      adminToken,
      fiche({ siret: "11112222333344", email: "Jeanne@Martin.fr" }),
    );

    // alors
    const id = created.data?.id;
    assert.ok(id);
    const saved = (await db.doc(`ci_cabinets/${cabinetId}/ci_assures/${id}`).get()).data();
    assert.equal(saved.email, "jeanne@martin.fr");
    assert.equal(saved.createdBy, adminUid);

    // quand
    const sameSiret = await call("assures-creer", courtierToken, fiche({ siret: "1111 2222 3333 44" }));

    // alors
    assert.equal(sameSiret.error?.status, "ALREADY_EXISTS");
    assert.equal(sameSiret.error.details?.reason, "duplicate_assure");
    assert.equal(sameSiret.error.details?.duplicateId, id);

    // quand
    const sameEmail = await call("assures-creer", courtierToken, fiche({ email: "jeanne@martin.fr" }));

    // alors
    assert.equal(sameEmail.error?.details?.field, "email");
  });

  it("doit créer le client quand celui qui a le même SIRET est en corbeille", async () => {
    // étant donné
    const first = await call("assures-creer", adminToken, fiche({ siret: "55556666777788" }));
    await db
      .doc(`ci_cabinets/${cabinetId}/ci_assures/${first.data.id}`)
      .update({ deletedAt: admin.firestore.Timestamp.now() });

    // quand
    const created = await call("assures-creer", adminToken, fiche({ siret: "55556666777788" }));

    // alors
    assert.ok(created.data?.id);
  });

  it("doit créer un homonyme d'un client existant (simple avertissement)", async () => {
    // quand
    // Même nom que les clients créés par les tests précédents, sans SIRET ni email.
    const created = await call("assures-creer", adminToken, fiche());

    // alors
    assert.ok(created.data?.id);
  });

  it("doit refuser une fiche invalide", async () => {
    // quand
    const refused = await call("assures-creer", adminToken, fiche({ siret: "1234" }));

    // alors
    assert.equal(refused.error?.status, "INVALID_ARGUMENT");
  });
});

describe("Modification de client (assures-modifier)", () => {
  const fiche = extra => ({ type: "pro", firstName: "Paul", lastName: "Durand", companyName: "Durand SAS", ...extra });

  describe("étant donné deux clients, chacun avec son SIRET et son email", () => {
    let a;
    let b;

    before(async () => {
      a = (await call("assures-creer", adminToken, fiche({ siret: "20002000200020", email: "a@durand.fr" }))).data.id;
      b = (await call("assures-creer", adminToken, fiche({ siret: "30003000300030", email: "b@durand.fr" }))).data.id;
    });

    it("doit modifier le client quand il garde son SIRET et son email", async () => {
      // quand
      const same = await call("assures-modifier", courtierToken, {
        id: a,
        fiche: fiche({ siret: "20002000200020", email: "A@durand.fr", phone: "0611" }),
      });

      // alors
      assert.equal(same.data?.id, a);
      const saved = (await db.doc(`ci_cabinets/${cabinetId}/ci_assures/${a}`).get()).data();
      assert.equal(saved.phone, "0611");
      assert.equal(saved.createdBy, adminUid);
      assert.ok(saved.updatedAt);
    });

    it("doit bloquer le SIRET d'un autre client", async () => {
      // quand
      const dupSiret = await call("assures-modifier", courtierToken, {
        id: a,
        fiche: fiche({ siret: "3000 3000 3000 30" }),
      });

      // alors
      assert.equal(dupSiret.error?.status, "ALREADY_EXISTS");
      assert.equal(dupSiret.error.details?.duplicateId, b);
    });

    it("doit bloquer l'email d'un autre client", async () => {
      // quand
      const dupEmail = await call("assures-modifier", courtierToken, { id: a, fiche: fiche({ email: "b@durand.fr" }) });

      // alors
      assert.equal(dupEmail.error?.details?.field, "email");
    });

    it("doit accepter le SIRET d'un autre client quand celui-ci est en corbeille", async () => {
      // étant donné
      await db.doc(`ci_cabinets/${cabinetId}/ci_assures/${b}`).update({ deletedAt: admin.firestore.Timestamp.now() });

      // quand
      const result = await call("assures-modifier", adminToken, { id: a, fiche: fiche({ siret: "30003000300030" }) });

      // alors
      assert.equal(result.data?.id, a);
    });
  });

  describe("étant donné un client enregistré", () => {
    let id;

    before(async () => {
      id = (await call("assures-creer", adminToken, fiche())).data.id;
    });

    it("doit refuser une fiche invalide", async () => {
      // quand
      const refused = await call("assures-modifier", adminToken, { id, fiche: fiche({ email: "x" }) });

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
    });

    it("doit refuser un client inconnu", async () => {
      // quand
      const refused = await call("assures-modifier", adminToken, { id: "inconnu", fiche: fiche() });

      // alors
      assert.equal(refused.error?.status, "NOT_FOUND");
    });

    it("doit refuser la modification quand le client est en corbeille", async () => {
      // étant donné
      await db.doc(`ci_cabinets/${cabinetId}/ci_assures/${id}`).update({ deletedAt: admin.firestore.Timestamp.now() });

      // quand
      const refused = await call("assures-modifier", adminToken, { id, fiche: fiche() });

      // alors
      assert.equal(refused.error?.status, "FAILED_PRECONDITION");
    });
  });
});

describe("Reprise du dernier dossier du client (dossiers-creer)", () => {
  const assureId = "assure-reprise";
  before(async () => {
    await db.doc(`ci_cabinets/${cabinetId}/ci_assures/${assureId}`).set({
      type: "particulier",
      firstName: "Lina",
      lastName: "Moreau",
      email: "lina@example.fr",
      address: { street: "2 rue Haute", postalCode: "69001", city: "Lyon", country: "FR" },
    });
  });

  it("doit ne rien reprendre quand c'est le premier dossier du client", async () => {
    // quand
    const { dossierId } = (await creer(adminToken, assureId)).data;

    // alors
    const created = await dossier(dossierId);
    assert.equal(created.reusedFrom, null);
    assert.deepEqual(created.toVerify, []);
    assert.equal(created.data["vehicle.brand"], undefined);
  });

  it("doit reprendre véhicule, conducteur et antécédents du dernier dossier, avec les antécédents « à vérifier »", async () => {
    // étant donné
    const first = await creer(adminToken, assureId);
    await call("dossiers-sauvegarder", adminToken, {
      dossierId: first.data.dossierId,
      patch: {
        "vehicle.brand": "Peugeot",
        "driver.licenseDate": "2010-05-01",
        "insuranceHistory.bonusMalus": { value: 0.85, knowledge: "KNOWN" },
        "insuranceHistory.previousInsurer": "MAAF",
        "client.firstName": "Autre prénom",
      },
    });

    // quand
    const second = await creer(adminToken, assureId);

    // alors
    const created = await dossier(second.data.dossierId);
    assert.deepEqual(created.reusedFrom, { dossierId: first.data.dossierId, reference: first.data.reference });
    assert.equal(created.data["vehicle.brand"], "Peugeot");
    assert.equal(created.data["driver.licenseDate"], "2010-05-01");
    assert.deepEqual(created.data["insuranceHistory.bonusMalus"], { value: 0.85, knowledge: "KNOWN" });
    assert.equal(created.data["client.firstName"], "Lina", "le client vient de sa fiche, pas du dossier précédent");
    assert.deepEqual(created.toVerify.sort(), ["insuranceHistory.bonusMalus", "insuranceHistory.previousInsurer"]);
    assert.ok(!created.completeness.missing.includes("vehicle.brand"));
    const [event] = await events(second.data.dossierId);
    assert.equal(event.data.reusedFrom, first.data.reference);
    assert.equal(event.data.toVerify, 2);
  });

  it("doit ignorer un dossier précédent quand il est dans la corbeille", async () => {
    // étant donné
    const latest = await creer(adminToken, assureId);
    await call("dossiers-sauvegarder", adminToken, {
      dossierId: latest.data.dossierId,
      patch: { "vehicle.brand": "Fiat" },
    });
    await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${latest.data.dossierId}`).update({ deletedAt: new Date() });

    // quand
    const { dossierId } = (await creer(adminToken, assureId)).data;

    // alors
    const created = await dossier(dossierId);
    assert.equal(created.data["vehicle.brand"], "Peugeot");
  });

  describe("étant donné un dossier repris, avec deux réponses « à vérifier »", () => {
    let dossierId;

    before(async () => {
      const created = await creer(adminToken, assureId);
      dossierId = created.data.dossierId;
    });

    it("doit retirer une réponse de la liste « à vérifier » quand elle est modifiée, puis quand elle est confirmée", async () => {
      // quand
      await call("dossiers-sauvegarder", adminToken, {
        dossierId,
        patch: { "insuranceHistory.bonusMalus": { value: 0.9, knowledge: "KNOWN" } },
      });

      // alors
      assert.deepEqual((await dossier(dossierId)).toVerify, ["insuranceHistory.previousInsurer"]);

      // quand
      await call("dossiers-sauvegarder", adminToken, {
        dossierId,
        patch: {},
        verified: ["insuranceHistory.previousInsurer"],
      });

      // alors
      const saved = await dossier(dossierId);
      assert.deepEqual(saved.toVerify, []);
      assert.equal(saved.data["insuranceHistory.previousInsurer"], "MAAF", "confirmer ne change pas la réponse");
    });

    it("doit refuser une liste de réponses confirmées invalide", async () => {
      // quand
      const refused = await call("dossiers-sauvegarder", adminToken, { dossierId, patch: {}, verified: "x" });

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
    });
  });
});
