// Tests d'intégration de l'analyse du besoin dans les emulators : enregistrement validé, trace des modifications,
// validation (« besoin_valide ») et annulation de la validation.
// Lancer avec : npm run test:integration
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { call, completeAutoData, DEVICE_A, ops, ouvrir, PASSWORD, signIn } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { createCabinet } = require("../lib/core/cabinet.utils.js");

admin.initializeApp({ projectId: "demo-courtier-intelligent" });
const db = admin.firestore();

let cabinetId;
let token;

const events = async dossierId => {
  const snapshot = await db.collection(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_events`).get();
  return snapshot.docs.map(d => d.data()).sort((a, b) => a.at.toMillis() - b.at.toMillis());
};
const dossier = async dossierId => (await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}`).get()).data();

/** Un dossier Auto complet, prêt pour l'analyse du besoin. */
async function completeDossier() {
  const { dossierId } = (await call("dossiers-creer", token, { assureId: "assure-1", productId: "auto" })).data;
  await call("dossiers-sauvegarder", token, { dossierId, patch: completeAutoData() });
  await call("dossiers-changerStatut", token, { dossierId, status: "complet" });
  return dossierId;
}

const need = overrides => ({
  coverageLevel: "tous_risques",
  budgetMax: 650,
  maxDeductible: 300,
  mandatoryGuarantees: ["RC", "VOL"],
  niceToHave: ["ASS"],
  notes: "Client sensible au prix",
  ...overrides,
});

before(async () => {
  ops("seed-catalog");
  const owner = await admin.auth().createUser({ email: "admin-besoin@test.fr", password: PASSWORD });
  cabinetId = await createCabinet({ name: "Cabinet Besoin", orias: null, ownerUid: owner.uid, planId: "cabinet" });
  await db.doc(`ci_cabinets/${cabinetId}/ci_assures/assure-1`).set({
    type: "particulier",
    firstName: "Jean",
    lastName: "Dupont",
    address: { city: "Paris" },
  });
  token = await signIn("admin-besoin@test.fr");
  await ouvrir(token, DEVICE_A);
});

describe("Enregistrement du besoin", () => {
  let dossierId;
  const saveNeed = value => call("dossiers-enregistrerBesoin", token, { dossierId, need: value });

  before(async () => {
    const { dossierId: draft } = (await call("dossiers-creer", token, { assureId: "assure-1", productId: "auto" }))
      .data;
    dossierId = draft;
  });

  it("doit refuser le besoin quand le dossier n'est pas complet", async () => {
    // quand
    const refused = await saveNeed(need());

    // alors
    assert.equal(refused.error?.status, "FAILED_PRECONDITION");
    assert.equal(refused.error.details?.reason, "need_not_editable");
  });

  describe("étant donné un dossier complet", () => {
    before(async () => {
      await call("dossiers-sauvegarder", token, { dossierId, patch: completeAutoData() });
      await call("dossiers-changerStatut", token, { dossierId, status: "complet" });
    });

    it("doit refuser un niveau de couverture inconnu, sans rien enregistrer", async () => {
      // quand
      const refused = await saveNeed(need({ coverageLevel: "luxe" }));

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
      assert.equal((await dossier(dossierId)).needAnalysis, null);
    });

    it("doit refuser un budget négatif, sans rien enregistrer", async () => {
      // quand
      const refused = await saveNeed(need({ budgetMax: -5 }));

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
      assert.equal((await dossier(dossierId)).needAnalysis, null);
    });

    it("doit refuser une garantie inconnue, sans rien enregistrer", async () => {
      // quand
      const refused = await saveNeed(need({ mandatoryGuarantees: ["ZZZ"] }));

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
      assert.equal((await dossier(dossierId)).needAnalysis, null);
    });

    it("doit refuser une garantie à la fois obligatoire et souhaitée, sans rien enregistrer", async () => {
      // quand
      const refused = await saveNeed(need({ mandatoryGuarantees: ["VOL"], niceToHave: ["VOL"] }));

      // alors
      assert.equal(refused.error?.status, "INVALID_ARGUMENT");
      assert.equal((await dossier(dossierId)).needAnalysis, null);
    });

    it("doit enregistrer le besoin et tracer chaque champ modifié, sans le contenu des notes", async () => {
      // quand
      const result = await saveNeed(need({ budgetMax: 0 }));

      // alors
      assert.equal(result.data.status, "complet");
      assert.deepEqual(result.data.changed.sort(), [
        "budgetMax",
        "coverageLevel",
        "mandatoryGuarantees",
        "maxDeductible",
        "niceToHave",
        "notes",
      ]);

      const stored = (await dossier(dossierId)).needAnalysis;
      assert.equal(stored.coverageLevel, "tous_risques");
      assert.equal(stored.budgetMax, 0, "0 est un budget, pas un champ vide");
      assert.equal(stored.validatedAt, null);

      const event = (await events(dossierId)).filter(e => e.type === "need_updated").at(-1);
      assert.deepEqual(event.data.changes.coverageLevel, { from: null, to: "tous_risques" });
      assert.deepEqual(event.data.changes.mandatoryGuarantees, { from: [], to: ["RC", "VOL"] });
      assert.deepEqual(event.data.changes.notes, { changed: true });
      assert.ok(!JSON.stringify(event.data).includes("sensible au prix"));
    });

    it("doit ne rien écrire dans l'historique quand rien n'a changé", async () => {
      // étant donné
      const before = (await events(dossierId)).length;

      // quand
      const result = await saveNeed(need({ budgetMax: 0, mandatoryGuarantees: ["VOL", "RC"] }));

      // alors
      assert.deepEqual(result.data.changed, []);
      assert.equal((await events(dossierId)).length, before);
    });
  });
});

describe("Validation du besoin", () => {
  let dossierId;
  const saveNeed = value => call("dossiers-enregistrerBesoin", token, { dossierId, need: value });
  const validate = () => call("dossiers-validerBesoin", token, { dossierId });

  before(async () => {
    dossierId = await completeDossier();
  });

  it("doit refuser de valider quand le besoin est absent", async () => {
    // quand
    const absent = await validate();

    // alors
    assert.equal(absent.error?.status, "FAILED_PRECONDITION");
    assert.equal(absent.error.details?.reason, "need_incomplete");
    assert.equal((await dossier(dossierId)).status, "complet");
  });

  it("doit refuser de valider quand le niveau de couverture manque", async () => {
    // étant donné
    await saveNeed(need({ coverageLevel: null }));

    // quand
    const refused = await validate();

    // alors
    assert.equal(refused.error?.details?.reason, "need_incomplete");
    assert.equal((await dossier(dossierId)).status, "complet");
  });

  it("doit refuser de valider quand la couverture n'a aucune garantie", async () => {
    // étant donné
    await saveNeed(need({ mandatoryGuarantees: [], niceToHave: [] }));

    // quand
    const refused = await validate();

    // alors
    assert.equal(refused.error?.details?.reason, "need_incomplete");
    assert.equal((await dossier(dossierId)).status, "complet");
  });

  it("doit valider le besoin : statut « besoin_valide », date de validation et trace", async () => {
    // étant donné
    await saveNeed(need());

    // quand
    const result = await validate();

    // alors
    assert.deepEqual(result.data, { status: "besoin_valide" });
    const validated = await dossier(dossierId);
    assert.equal(validated.status, "besoin_valide");
    assert.ok(validated.needAnalysis.validatedAt);
    assert.deepEqual((await events(dossierId)).at(-1).data, { from: "complet", to: "besoin_valide", need: true });
  });

  it("doit ne rien changer quand le besoin est validé une seconde fois", async () => {
    // quand
    const result = await validate();

    // alors
    assert.deepEqual(result.data, { status: "besoin_valide" });
  });

  it("doit figer le questionnaire du produit à la validation", async () => {
    // alors
    const validated = await dossier(dossierId);
    assert.ok(Array.isArray(validated.questionnaireSnapshot) && validated.questionnaireSnapshot.length > 0);
  });

  it("doit ne poser le statut « besoin_valide » que par la validation du besoin", async () => {
    // étant donné
    const other = await completeDossier();

    // quand
    const refused = await call("dossiers-changerStatut", token, { dossierId: other, status: "besoin_valide" });

    // alors
    assert.equal(refused.error?.details?.reason, "use_validate_need");
  });

  it("doit annuler la validation, et tracer les deux changements, quand un besoin validé est modifié", async () => {
    // quand
    const result = await saveNeed(need({ budgetMax: 800 }));

    // alors
    assert.equal(result.data.status, "complet");

    const reopened = await dossier(dossierId);
    assert.equal(reopened.status, "complet");
    assert.equal(reopened.needAnalysis.validatedAt, null);
    assert.equal(reopened.needAnalysis.budgetMax, 800);

    // Les deux événements sont écrits dans la même transaction (même horodatage) : on les cherche par type.
    const all = await events(dossierId);
    const updated = all.filter(e => e.type === "need_updated").at(-1);
    const statusChange = all.filter(e => e.type === "status_changed").at(-1);
    assert.deepEqual(updated.data.changes.budgetMax, { from: 650, to: 800 });
    assert.deepEqual(statusChange.data, { from: "besoin_valide", to: "complet", automatic: true });
  });

  it("doit aussi annuler la validation quand un dossier validé repasse en « complet »", async () => {
    // étant donné
    await validate();

    // quand
    const result = await call("dossiers-changerStatut", token, { dossierId, status: "complet" });

    // alors
    assert.deepEqual(result.data, { status: "complet" });
    assert.equal((await dossier(dossierId)).needAnalysis.validatedAt, null);
  });
});
