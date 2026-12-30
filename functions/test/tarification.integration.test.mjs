// Tests d'intégration des functions tarification-* dans les emulators : lancement (bloqué sans besoin validé),
// relance d'un job en échec, réponses aux champs manquants, saisie manuelle d'une offre.
// Lancer avec : npm run test:integration
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { call, cocherExtranetsAuto, completeAutoData, DEVICE_A, ops, ouvrir, PASSWORD, signIn } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { createCabinet } = require("../lib/core/cabinet.utils.js");
const { setCabinetClaims } = require("../lib/core/auth.utils.js");

admin.initializeApp({ projectId: "demo-courtier-intelligent" });
const db = admin.firestore();

let cabinetId;
let uid;
let token;

const dossier = async dossierId => (await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}`).get()).data();
const job = async (dossierId, insurerId = "allianz") =>
  (await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/${insurerId}`).get()).data();
const offer = async (dossierId, insurerId = "allianz") =>
  (await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_offers/${insurerId}`).get()).data();
const eventTypes = async dossierId =>
  (await db.collection(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_events`).get()).docs.map(d =>
    d.get("type"),
  );

const lancer = (dossierId, insurerId = "allianz") => call("tarification-lancer", token, { dossierId, insurerId });

/** Un dossier Auto complet ; `validated` : besoin validé, prêt à tarifer. */
async function newDossier({ validated = true, productId = "auto" } = {}) {
  const { dossierId } = (await call("dossiers-creer", token, { assureId: "assure-1", productId })).data;
  await call("dossiers-sauvegarder", token, { dossierId, patch: completeAutoData() });
  await call("dossiers-changerStatut", token, { dossierId, status: "complet" });
  if (validated) {
    await call("dossiers-enregistrerBesoin", token, {
      dossierId,
      need: {
        coverageLevel: "tous_risques",
        budgetMax: 700,
        maxDeductible: 300,
        mandatoryGuarantees: ["RC"],
        niceToHave: [],
        notes: null,
      },
    });
    await call("dossiers-validerBesoin", token, { dossierId });
  }
  return dossierId;
}

const manualOffer = overrides => ({
  quoteNumber: " DEV-42 ",
  premiumAnnual: 640,
  premiumMonthly: null,
  deductibles: { general: 300 },
  guarantees: [{ code: "RC", label: "x", included: true, limit: null, deductible: null }],
  exclusions: [" Conduite sans permis "],
  ...overrides,
});

before(async () => {
  ops("seed-catalog");
  const owner = await admin.auth().createUser({ email: "admin-tarif@test.fr", password: PASSWORD });
  uid = owner.uid;
  cabinetId = await createCabinet({ name: "Cabinet Tarification", orias: null, ownerUid: uid, planId: "cabinet" });
  await db
    .doc(`ci_cabinets/${cabinetId}/ci_assures/assure-1`)
    .set({ type: "particulier", firstName: "Jean", lastName: "Dupont" });
  await cocherExtranetsAuto(db, cabinetId);
  token = await signIn("admin-tarif@test.fr");
  await ouvrir(token, DEVICE_A);
});

describe("Lancer une tarification", () => {
  const DEMO = "assureur-horizon-local"; // autoSubmitAllowed: true au catalogue (démo locale)

  it("doit refuser quand le besoin n’est pas validé", async () => {
    // étant donné
    const dossierId = await newDossier({ validated: false });

    // quand
    const { error } = await lancer(dossierId);

    // alors
    assert.equal(error.status, "FAILED_PRECONDITION");
    assert.equal(error.details.reason, "need_not_validated");
    assert.equal(await job(dossierId), undefined);
  });

  it("doit écrire le job « requested » avec quoteData, passer le dossier en tarification et renvoyer l’extranet", async () => {
    // étant donné
    const dossierId = await newDossier();

    // quand
    const { data } = await lancer(dossierId);

    // alors
    assert.equal(data.dossierStatus, "tarification");
    assert.equal(data.attempts, 1);
    assert.match(data.extranetUrl, /^https:\/\/authentification-courtage\.allianz\.fr\//);

    const written = await job(dossierId);
    assert.equal(written.status, "requested");
    assert.equal(written.ownerUid, uid);
    assert.equal(written.quoteData["vehicle.registration"], "AB-123-CD");
    assert.deepEqual(written.quoteData["insuranceHistory.claimsCount"], { value: 0, knowledge: "KNOWN" });
    assert.equal(written.dossierReference, (await dossier(dossierId)).reference);
    assert.ok(written.productPaths.includes("vehicle.registration"));
    assert.equal((await dossier(dossierId)).status, "tarification");
    assert.ok((await eventTypes(dossierId)).includes("pricing_requested"));
  });

  describe("étant donné une tarification en cours chez Allianz", () => {
    let dossierId;

    beforeEach(async () => {
      dossierId = await newDossier();
      await lancer(dossierId);
    });

    it("doit ne pas relancer le job en cours", async () => {
      // quand
      const { error } = await lancer(dossierId);

      // alors
      assert.equal(error.details.reason, "job_in_progress");
    });

    it("doit refuser un assureur inconnu", async () => {
      // quand
      const { error } = await lancer(dossierId, "assureur-inconnu");

      // alors
      assert.equal(error.status, "NOT_FOUND");
    });
  });

  it("doit ne pas autoriser le clic final automatique quand le cabinet ne l’a pas activé", async () => {
    // étant donné
    const dossierId = await newDossier();

    // quand
    await lancer(dossierId, DEMO);

    // alors
    assert.equal((await job(dossierId, DEMO)).autoSubmit, false);
  });

  describe("étant donné un cabinet qui a activé le clic final automatique", () => {
    let dossierId;

    before(async () => {
      await db.doc(`ci_cabinets/${cabinetId}`).update({ autoSubmitInsurers: ["allianz", DEMO] });
      dossierId = await newDossier();
    });

    after(async () => {
      await db.doc(`ci_cabinets/${cabinetId}`).update({ autoSubmitInsurers: [] });
    });

    it("doit autoriser le clic final automatique quand le catalogue l’autorise aussi", async () => {
      // quand
      await lancer(dossierId, DEMO);

      // alors
      assert.equal((await job(dossierId, DEMO)).autoSubmit, true);
    });

    it("doit ne pas autoriser le clic final automatique quand le catalogue ne l’autorise pas", async () => {
      // quand
      await lancer(dossierId, "allianz");

      // alors
      assert.equal((await job(dossierId, "allianz")).autoSubmit, false);
    });
  });

  it("doit relancer un job en échec : nouvelle tentative, erreur effacée", async () => {
    // étant donné
    const dossierId = await newDossier();
    await lancer(dossierId);
    await db
      .doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/allianz`)
      .update({ status: "failed", error: "Page inconnue" });

    // quand
    const { data } = await lancer(dossierId);

    // alors
    assert.equal(data.attempts, 2);
    const relaunched = await job(dossierId);
    assert.equal(relaunched.status, "requested");
    assert.equal(relaunched.error, null);
  });
});

describe("Champs manquants", () => {
  // Les tests s'enchaînent sur le même job : les refus le laissent en attente, les réponses acceptées le font avancer.
  describe("étant donné un job qui attend la profession et la date d'achat", () => {
    let dossierId;
    const completer = answers => call("tarification-completer", token, { dossierId, insurerId: "allianz", answers });

    before(async () => {
      dossierId = await newDossier();
      await lancer(dossierId);
      await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/allianz`).update({
        status: "needs_info",
        missingFields: [
          { canonicalPath: "driver.profession", label: "Profession", type: "text" },
          { canonicalPath: "vehicle.purchaseDate", label: "Date d'achat", type: "date" },
        ],
      });
    });

    it("doit refuser un champ non demandé", async () => {
      // quand
      const { error } = await completer({ "driver.phone": "0600000000" });

      // alors
      assert.equal(error.status, "INVALID_ARGUMENT");
    });

    it("doit refuser une valeur invalide", async () => {
      // quand
      const { error } = await completer({ "driver.profession": "Infirmière", "vehicle.purchaseDate": "hier" });

      // alors
      assert.equal(error.status, "INVALID_ARGUMENT");
    });

    it("doit refuser une réponse incomplète", async () => {
      // quand
      const { error } = await completer({ "driver.profession": "Infirmière" });

      // alors
      assert.equal(error.details.reason, "incomplete");
    });

    it("doit enregistrer les réponses dans le dossier et mettre à jour quoteData (signal de reprise pour l’extension)", async () => {
      // quand
      const { data } = await completer({ "driver.profession": "Infirmière", "vehicle.purchaseDate": "2020-02-01" });

      // alors
      assert.equal(data.success, true);
      assert.equal((await dossier(dossierId)).data["driver.profession"], "Infirmière");
      const updated = await job(dossierId);
      assert.equal(updated.quoteData["driver.profession"], "Infirmière");
      assert.equal(updated.quoteData["vehicle.purchaseDate"], "2020-02-01");
      assert.deepEqual(updated.missingFields, []);
      assert.ok((await eventTypes(dossierId)).includes("pricing_completed"));
    });

    it("doit refuser les réponses quand le job n’attend plus d’informations", async () => {
      // étant donné
      await db
        .doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/allianz`)
        .update({ status: "filling" });

      // quand
      const { error } = await completer({ "driver.profession": "Infirmière" });

      // alors
      assert.equal(error.details.reason, "not_waiting_info");
    });
  });
});

describe("Saisie manuelle d’une offre", () => {
  const saisir = (dossierId, offerInput, document) =>
    call("tarification-saisirOffre", token, {
      dossierId,
      insurerId: "april",
      offer: offerInput,
      ...(document ? { document } : {}),
    });

  it("doit refuser l’offre quand le besoin n’est pas validé", async () => {
    // étant donné
    const draft = await newDossier({ validated: false });

    // quand
    const { error } = await saisir(draft, manualOffer());

    // alors
    assert.equal(error.details.reason, "need_not_validated");
  });

  it("doit refuser une offre sans prime", async () => {
    // étant donné
    const dossierId = await newDossier();

    // quand
    const { error } = await saisir(dossierId, manualOffer({ premiumAnnual: null }));

    // alors
    assert.equal(error.status, "INVALID_ARGUMENT");
  });

  it("doit refuser une offre avec une garantie inconnue", async () => {
    // étant donné
    const dossierId = await newDossier();

    // quand
    const { error } = await saisir(
      dossierId,
      manualOffer({ guarantees: [{ code: "XYZ", included: true, limit: null, deductible: null }] }),
    );

    // alors
    assert.equal(error.status, "INVALID_ARGUMENT");
  });

  it("doit refuser un devis rangé hors du dossier", async () => {
    // étant donné
    const dossierId = await newDossier();
    const document = { storagePath: `cabinets/autre/dossiers/${dossierId}/devis/devis.pdf`, fileName: "devis.pdf" };

    // quand
    const { error } = await saisir(dossierId, manualOffer(), document);

    // alors
    assert.equal(error.status, "INVALID_ARGUMENT");
  });

  it("doit écrire l’offre « manual » nettoyée et le devis joint, et marquer le job en tarif obtenu", async () => {
    // étant donné
    const dossierId = await newDossier();
    await lancer(dossierId, "april");
    await db
      .doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/april`)
      .update({ status: "failed", error: "Extranet indisponible" });
    const storagePath = `cabinets/${cabinetId}/dossiers/${dossierId}/devis/april-1.pdf`;

    // quand
    const { data } = await saisir(dossierId, manualOffer(), { storagePath, fileName: "devis B.pdf" });

    // alors
    assert.ok(data.documentId);

    const saved = await offer(dossierId, "april");
    assert.equal(saved.source, "manual");
    assert.equal(saved.quoteNumber, "DEV-42");
    assert.equal(saved.guarantees[0].label, "Responsabilité civile");
    assert.deepEqual(saved.exclusions, ["Conduite sans permis"]);
    assert.equal(saved.enteredBy, uid);
    assert.equal(saved.documentId, data.documentId);

    const document = (
      await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_documents/${data.documentId}`).get()
    ).data();
    assert.equal(document.type, "devis");
    assert.equal(document.storagePath, storagePath);
    assert.equal((await job(dossierId, "april")).status, "captured");
    assert.ok((await eventTypes(dossierId)).includes("offer_entered"));
  });

  it("doit passer le dossier en tarification quand aucun job n’a été lancé", async () => {
    // étant donné
    const dossierId = await newDossier();

    // quand
    const { data } = await saisir(dossierId, manualOffer({ premiumAnnual: null, premiumMonthly: 55 }));

    // alors
    assert.equal(data.dossierStatus, "tarification");
    assert.equal(await job(dossierId, "april"), undefined);
  });
});

describe("Annulation, données modifiées, corbeille", () => {
  const jobRef = (dossierId, insurerId = "allianz") =>
    db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/${insurerId}`);
  const offerRef = (dossierId, insurerId = "april") =>
    db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_offers/${insurerId}`);

  describe("étant donné une tarification lancée chez Allianz", () => {
    let dossierId;

    beforeEach(async () => {
      dossierId = await newDossier();
      await lancer(dossierId);
    });

    it("doit annuler un job bloqué (tout membre) une seule fois, puis permettre la relance", async () => {
      // quand
      const cancelled = await call("tarification-annuler", token, { dossierId, insurerId: "allianz" });

      // alors
      assert.deepEqual(cancelled.data, { status: "cancelled" });
      assert.equal((await job(dossierId)).status, "cancelled");
      assert.ok((await eventTypes(dossierId)).includes("pricing_cancelled"));

      // quand
      const repeated = await call("tarification-annuler", token, { dossierId, insurerId: "allianz" });

      // alors
      assert.equal(repeated.error.details.reason, "job_not_active");

      // quand
      const relaunched = await lancer(dossierId);

      // alors
      assert.equal(relaunched.data.attempts, 2);
    });

    it("doit rendre périmées les offres déjà obtenues, et refuser de les retenir, quand une réponse modifie une donnée connue", async () => {
      // étant donné
      await offerRef(dossierId).set({
        source: "auto",
        premiumAnnual: 500,
        guarantees: [],
        exclusions: [],
        deductibles: {},
      });
      await jobRef(dossierId).update({
        status: "needs_info",
        missingFields: [{ canonicalPath: "vehicle.registration", label: "Immatriculation", type: "text" }],
      });

      // quand
      await call("tarification-completer", token, {
        dossierId,
        insurerId: "allianz",
        answers: { "vehicle.registration": "ZZ-999-ZZ" },
      });

      // alors
      assert.equal((await offer(dossierId, "april")).stale, true);
      assert.ok((await eventTypes(dossierId)).includes("offers_stale"));

      // quand
      const decision = await call("dossiers-decider", token, {
        dossierId,
        insurerId: "april",
        justification: "Meilleur rapport garanties / prix",
      });

      // alors
      assert.equal(decision.error?.details?.reason, "offer_stale");
    });

    it("doit annuler les jobs en cours quand le dossier est classé sans suite", async () => {
      // quand
      const { data } = await call("dossiers-classerSansSuite", token, { dossierId, motif: "Le client a renoncé" });

      // alors
      assert.deepEqual(data, { status: "sans_suite", cancelledJobs: 1 });
      assert.equal((await job(dossierId)).status, "cancelled");
    });

    it("doit annuler les jobs en cours quand le dossier va à la corbeille", async () => {
      // quand
      await call("corbeille-supprimer", token, { kind: "dossier", id: dossierId });

      // alors
      assert.equal((await job(dossierId)).status, "cancelled");
    });

    it("doit refuser de supprimer définitivement un dossier déjà proposé au client", async () => {
      // étant donné
      await call("corbeille-supprimer", token, { kind: "dossier", id: dossierId });
      await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}`).update({ status: "proposition_envoyee" });

      // quand
      const refused = await call("corbeille-supprimerDefinitivement", token, { kind: "dossier", id: dossierId });

      // alors
      assert.equal(refused.error?.details?.reason, "dossier_protected");
    });
  });

  it("doit restaurer sans erreur un dossier sans client", async () => {
    // étant donné
    const dossierId = await newDossier({ validated: false });
    await db
      .doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}`)
      .update({ assureId: admin.firestore.FieldValue.delete(), deletedAt: new Date() });

    // quand
    const restored = await call("corbeille-restaurer", token, { kind: "dossier", id: dossierId });

    // alors
    assert.deepEqual(restored.data, { ok: true });
  });
});

describe("Assureur ajouté pendant la tarification", () => {
  // Deux assureurs de test : A ne demande aucun complément, B exige la catégorie socio-professionnelle (hors socle).
  const A = "lotb-assureur-a";
  const B = "lotb-assureur-b";
  const PATH = "driver.socioProfessionalCategory";
  const sauvegarder = (dossierId, insurerIds, patch = {}) =>
    call("dossiers-sauvegarder", token, { dossierId, insurerIds, patch });

  before(async () => {
    const base = {
      name: "Assureur de test",
      extranetUrl: "https://extranet.test/",
      extranetDomains: ["extranet.test"],
    };
    await db.doc(`ci_insurers/${A}`).set({ ...base, productsSupported: ["auto"], questions: { auto: [] } });
    await db.doc(`ci_insurers/${B}`).set({ ...base, productsSupported: ["auto"], questions: { auto: [PATH] } });
    await cocherExtranetsAuto(db, cabinetId);
  });

  /** Dossier en tarification chez A, sans la réponse que B exige (facultative pour A). */
  async function pricingAtA() {
    const { dossierId } = (await call("dossiers-creer", token, { assureId: "assure-1", productId: "auto" })).data;
    // Réponse effacée : un dossier précédent du client a pu la fournir (reprise du dernier dossier).
    const data = { ...completeAutoData(), [PATH]: null };
    assert.ok((await call("dossiers-sauvegarder", token, { dossierId, insurerIds: [A], patch: data })).data);
    assert.ok((await call("dossiers-changerStatut", token, { dossierId, status: "complet" })).data);
    await call("dossiers-enregistrerBesoin", token, {
      dossierId,
      need: {
        coverageLevel: "tous_risques",
        budgetMax: 700,
        maxDeductible: 300,
        mandatoryGuarantees: ["RC"],
        niceToHave: [],
        notes: null,
      },
    });
    assert.ok((await call("dossiers-validerBesoin", token, { dossierId })).data);
    assert.equal((await lancer(dossierId, A)).data.dossierStatus, "tarification");
    return dossierId;
  }

  describe("étant donné un dossier en tarification chez A, sans la réponse que B exige", () => {
    let dossierId;

    beforeEach(async () => {
      dossierId = await pricingAtA();
    });

    it("doit exiger les réponses aux compléments du nouvel assureur, puis figer le questionnaire complété", async () => {
      // étant donné
      const before = await dossier(dossierId);
      const optional = before.questionnaireSnapshot.find(section => section.optional);
      assert.ok(optional.questions.some(question => question.canonicalPath === PATH));
      const jobA = await job(dossierId, A);

      // quand
      const refused = await sauvegarder(dossierId, [A, B]);

      // alors
      assert.equal(refused.error.status, "INVALID_ARGUMENT");
      assert.equal(refused.error.details.reason, "incomplete");
      assert.deepEqual(refused.error.details.missing, [PATH]);
      assert.match(refused.error.message, /^Renseignez : .+\.$/);
      assert.deepEqual((await dossier(dossierId)).insurerIds, [A]);

      // quand
      const { data } = await sauvegarder(dossierId, [A, B], { [PATH]: "cadre" });

      // alors
      assert.equal(data.status, "tarification");
      const after = await dossier(dossierId);
      assert.deepEqual(after.insurerIds, [A, B]);
      assert.equal(after.data[PATH], "cadre");
      const asked = after.questionnaireSnapshot
        .filter(section => !section.optional)
        .flatMap(section => section.questions)
        .find(question => question.canonicalPath === PATH);
      assert.equal(asked?.required, true);
      assert.ok(
        !after.questionnaireSnapshot
          .filter(section => section.optional)
          .some(section => section.questions.some(question => question.canonicalPath === PATH)),
      );
      const events = (await db.collection(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_events`).get()).docs;
      const added = events.filter(event => event.get("type") === "insurers_added");
      assert.equal(added.length, 1);
      assert.deepEqual(added[0].get("data"), { insurers: [B], questions: 1 });
      // Tarification en cours chez A : intacte (première réponse à une question ajoutée).
      assert.deepEqual(await job(dossierId, A), jobA);
      assert.ok(!(await eventTypes(dossierId)).includes("offers_stale"));

      // quand
      const launchedAtB = await lancer(dossierId, B);

      // alors
      // Le job part chez B avec le questionnaire complété.
      assert.ok(launchedAtB.data);
      const jobB = await job(dossierId, B);
      assert.ok(jobB.productPaths.includes(PATH));
      assert.equal(jobB.quoteData[PATH], "cadre");
    });

    it("doit refuser de retirer un assureur choisi", async () => {
      // quand
      const removed = await sauvegarder(dossierId, [B]);

      // alors
      assert.equal(removed.error.status, "FAILED_PRECONDITION");
      assert.equal(removed.error.details.reason, "pricing_remove");
    });

    it("doit ne rien changer quand la liste des assureurs est identique", async () => {
      // étant donné
      const before = await dossier(dossierId);

      // quand
      const result = await sauvegarder(dossierId, [A]);

      // alors
      assert.ok(result.data);
      const after = await dossier(dossierId);
      assert.deepEqual(after.insurerIds, [A]);
      assert.deepEqual(after.questionnaireSnapshot, before.questionnaireSnapshot);
      assert.ok(!(await eventTypes(dossierId)).includes("insurers_added"));
    });

    it("doit refuser d’ajouter un assureur inconnu", async () => {
      // quand
      const unknown = await sauvegarder(dossierId, [A, "assureur-inconnu"]);

      // alors
      assert.equal(unknown.error.details.reason, "insurer_not_available");
    });
  });
});

describe("Fiabilité des extranets (fiabilite-extranets)", () => {
  it("doit donner le bilan par assureur des tarifications lancées ci-dessus, avec les incidents de l’extension", async () => {
    // étant donné
    await db.collection("ci_extensionReports").add({
      insurerId: "allianz",
      origin: "https://extranet.allianz.fr",
      step: "extract",
      issue: "premium_not_found",
      at: admin.firestore.FieldValue.serverTimestamp(),
    });

    // quand
    const { data } = await call("fiabilite-extranets", token, { days: 7 });

    // alors
    assert.equal(data.periodDays, 7);
    assert.equal(data.truncated, false);
    assert.ok(data.dossiersRead > 0);
    const allianz = data.insurers.find(insurer => insurer.insurerId === "allianz");
    assert.ok(allianz.launched > 0);
    assert.ok(allianz.cancelled > 0, "jobs annulés plus haut");
    assert.ok(allianz.platformIssuesTotal >= 1);
    assert.ok(allianz.platformIssues.some(i => i.step === "extract" && i.issue === "premium_not_found"));
    const april = data.insurers.find(insurer => insurer.insurerId === "april");
    assert.ok(april.capturedManual >= 1, "offre saisie à la main plus haut");
  });

  it("doit refuser une période hors 7, 30 ou 90 jours", async () => {
    // quand
    const { error } = await call("fiabilite-extranets", token, { days: 14 });

    // alors
    assert.equal(error.status, "INVALID_ARGUMENT");
  });

  it("doit refuser le bilan à un courtier : il est réservé aux admins du cabinet", async () => {
    // étant donné
    const courtier = await admin.auth().createUser({ email: "courtier-fiabilite@test.fr", password: PASSWORD });
    await db
      .doc(`ci_cabinets/${cabinetId}/ci_members/${courtier.uid}`)
      .set({ email: "courtier-fiabilite@test.fr", role: "courtier", status: "active" });
    await setCabinetClaims(courtier.uid, cabinetId, "courtier");
    const courtierToken = await signIn("courtier-fiabilite@test.fr");
    await ouvrir(courtierToken, DEVICE_A);

    // quand
    const { error } = await call("fiabilite-extranets", courtierToken, { days: 30 });

    // alors
    assert.equal(error.status, "PERMISSION_DENIED");
  });
});

describe("Extranets cochés par produit (D-09)", () => {
  // Un assureur pour les deux produits, et un seulement pour l'Habitation.
  const BOTH = "d09-auto-habitation";
  const HOME = "d09-habitation";
  const QUESTION = "extra.d09_surface";
  const cabinet = () => db.doc(`ci_cabinets/${cabinetId}`);
  const cocher = insurersByProduct => cabinet().update({ insurersByProduct });
  let before09;

  before(async () => {
    before09 = (await cabinet().get()).data();
    const base = { extranetUrl: "https://extranet.test/", extranetDomains: ["extranet.test"], questions: {} };
    await db.doc(`ci_insurers/${BOTH}`).set({ ...base, name: "Les deux", productsSupported: ["auto", "habitation"] });
    await db.doc(`ci_insurers/${HOME}`).set({ ...base, name: "Habitation", productsSupported: ["habitation"] });
    // Le questionnaire Habitation n'existe pas encore : celui de l'Auto en tient lieu, plus une question de BOTH.
    const auto = (await db.doc("ci_products/auto").get()).data();
    const section = {
      title: "Questions des assureurs",
      discovered: true,
      questions: [
        {
          canonicalPath: QUESTION,
          label: "Surface",
          type: "text",
          required: true,
          discoveredOn: [{ insurerId: BOTH, origin: "https://extranet.test", fieldKey: "surface", required: true }],
        },
      ],
    };
    const questionnaireSchema = [...auto.questionnaireSchema, section];
    await db.doc("ci_products/habitation").set({ ...auto, name: "Habitation", questionnaireSchema });
  });

  after(async () => {
    // Les autres tests de ce fichier n'utilisent que l'Auto, avec tous les extranets cochés.
    await cabinet().set(before09);
    await db.doc("ci_products/habitation").delete();
  });

  it("doit accepter un extranet coché pour l'Auto dans un dossier Auto, et le refuser dans un dossier Habitation", async () => {
    // étant donné
    await cocher({ auto: [BOTH], habitation: [HOME] });
    const auto = await newDossier();
    const habitation = await newDossier({ productId: "habitation" });

    // alors
    assert.equal((await lancer(auto, BOTH)).data.dossierStatus, "tarification");
    assert.equal((await lancer(habitation, BOTH)).error.details.reason, "insurer_not_available");
    assert.equal((await lancer(habitation, HOME)).data.dossierStatus, "tarification");
  });

  it("doit refuser un extranet coché pour un produit qu'il ne traite pas", async () => {
    // étant donné
    await cocher({ auto: [HOME, BOTH] });
    const dossierId = await newDossier();

    // quand
    const { error } = await lancer(dossierId, HOME);

    // alors
    assert.equal(error.details.reason, "insurer_not_available");
    assert.equal(await job(dossierId, HOME), undefined);
  });

  it("doit demander de cocher les extranets, sans changer le dossier, quand aucun ne l'est pour le produit", async () => {
    // étant donné
    await cocher({ auto: [], habitation: [HOME] });
    const dossierId = await newDossier();
    const avant = await dossier(dossierId);

    // quand
    const { error } = await lancer(dossierId, BOTH);

    // alors
    assert.equal(error.status, "FAILED_PRECONDITION");
    assert.equal(error.details.reason, "no_insurer_enabled");
    assert.match(error.message, /cocher dans Paramètres/);
    assert.deepEqual(await dossier(dossierId), avant);
    assert.equal(await job(dossierId, BOTH), undefined);
  });

  it("doit accepter le devis saisi à la main d'un assureur non coché, et le refuser s'il ne traite pas le produit", async () => {
    // étant donné
    await cocher({ auto: [] });
    const dossierId = await newDossier();
    const saisir = insurerId =>
      call("tarification-saisirOffre", token, { dossierId, insurerId, offer: manualOffer(), document: null });

    // alors
    assert.equal((await saisir(BOTH)).data.dossierStatus, "tarification");
    assert.equal((await offer(dossierId, BOTH)).premiumAnnual, 640);
    assert.equal((await saisir(HOME)).error.details.reason, "insurer_not_available");
  });

  it("doit laisser finir la tarification en cours d'un extranet décoché, mais ne plus en lancer de nouvelle", async () => {
    // étant donné
    await cocher({ auto: [BOTH, "allianz"] });
    const dossierId = await newDossier();
    await lancer(dossierId, BOTH);
    await db.doc(`ci_cabinets/${cabinetId}/ci_dossiers/${dossierId}/ci_quoteJobs/${BOTH}`).update({
      status: "needs_info",
      missingFields: [{ canonicalPath: "driver.profession", label: "Profession", type: "text" }],
    });

    // quand
    await cocher({ auto: ["allianz"] });
    const answers = { "driver.profession": "Ingénieur" };
    const completed = await call("tarification-completer", token, { dossierId, insurerId: BOTH, answers });

    // alors
    assert.equal(completed.data.success, true);
    assert.equal((await job(dossierId, BOTH)).quoteData["driver.profession"], "Ingénieur");
    assert.equal((await lancer(await newDossier(), BOTH)).error.details.reason, "insurer_not_available");
  });

  it("doit rendre obligatoires les questions des extranets cochés pour le produit, et seulement les communes sans extranet coché", async () => {
    // étant donné
    const missing = async () => {
      const created = await call("dossiers-creer", token, { assureId: "assure-1", productId: "habitation" });
      return (await dossier(created.data.dossierId)).completeness.missing;
    };

    // quand
    await cocher({ auto: [BOTH], habitation: [BOTH] });
    const checked = await missing();
    await cocher({ auto: [BOTH], habitation: [] });
    const unchecked = await missing();

    // alors
    assert.ok(checked.includes(QUESTION));
    assert.deepEqual(unchecked, checked.filter(path => path !== QUESTION));
  });

  it("doit garder pour l'Auto le choix qu'un cabinet avait déjà fait, sans rien faire", async () => {
    // étant donné
    const { insurersByProduct: _nouveau, ...ancien } = before09;
    await cabinet().set({ ...ancien, enabledInsurers: ["allianz"] });
    const dossierId = await newDossier();

    // alors
    assert.equal((await lancer(dossierId, "allianz")).data.dossierStatus, "tarification");
    assert.equal((await lancer(dossierId, BOTH)).error.details.reason, "insurer_not_available");
    assert.equal(
      (await lancer(await newDossier({ productId: "habitation" }), BOTH)).error.details.reason,
      "no_insurer_enabled",
    );
  });

  it("doit refuser de tarifer à un cabinet qui n'avait rien coché", async () => {
    // étant donné
    const { insurersByProduct: _nouveau, ...ancien } = before09;
    await cabinet().set({ ...ancien, enabledInsurers: [] });

    // alors
    assert.equal((await lancer(await newDossier())).error.details.reason, "no_insurer_enabled");
  });
});
