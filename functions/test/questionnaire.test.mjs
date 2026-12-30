// Règles du questionnaire (complétude, conditions, validation, quoteData) et machine à états des dossiers,
// vérifiées sur le vrai questionnaire Auto du catalogue.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildQuoteData,
  computeCompleteness,
  isAnswered,
  isQuestionVisible,
  isTransitionAllowed,
  questionFor,
  validateAnswer,
} = require("../lib/shared/index.js");
const { loadCatalog } = require("../lib/ops/catalog.js");
const { formatReference } = require("../lib/core/dossier-reference.js");

const { catalog } = loadCatalog();
const schema = catalog.products.find(p => p.id === "auto").questionnaireSchema;
const question = path => questionFor(schema, path);

/** Toutes les réponses obligatoires d'un dossier Auto sans historique d'assurance particulier. */
const completeData = () => ({
  "client.lastName": "Dupont",
  "client.firstName": "Jean",
  "client.birthDate": "1985-03-12",
  "client.email": "jean@example.fr",
  "client.address.street": "1 rue de la Paix",
  "client.address.postalCode": "75002",
  "client.address.city": "Paris",
  "vehicle.registration": "AB-123-CD",
  "vehicle.brand": "Renault",
  "vehicle.model": "Clio",
  "vehicle.version": "1.0 TCe 90 Zen",
  "vehicle.firstRegistrationDate": "2019-05-01",
  "vehicle.fiscalPower": 5,
  "vehicle.energyType": "essence",
  "vehicle.vehicleType": "voiture",
  "vehicle.usage": "prive",
  "vehicle.parkingType": "garage_prive",
  "vehicle.parkingPostalCode": "75002",
  "vehicle.parkingCity": "Paris",
  "driver.lastName": "Dupont",
  "driver.firstName": "Jean",
  "driver.birthDate": "1985-03-12",
  "driver.licenseDate": "2004-07-01",
  "driver.licenseType": "B",
  "driver.socioProfessionalCategory": "cadre",
  "insuranceHistory.currentlyInsured": false,
  "insuranceHistory.bonusMalus": { value: 0.9, knowledge: "KNOWN" },
  "insuranceHistory.claimsCount": { value: 0, knowledge: "KNOWN" },
  "insuranceHistory.nonResponsibleClaimsCount": { value: 0, knowledge: "KNOWN" },
  "insuranceHistory.wasTerminated": false,
});

describe("Complétude", () => {
  it("doit lister tous les champs obligatoires visibles quand le dossier est vide", () => {
    // quand
    const { ok, missing } = computeCompleteness(schema, {});

    // alors
    assert.equal(ok, false);
    assert.ok(missing.includes("client.lastName"));
    assert.ok(missing.includes("insuranceHistory.currentlyInsured"));
    // Les champs conditionnels ne sont pas demandés tant que leur condition n'est pas remplie.
    assert.ok(!missing.includes("insuranceHistory.previousInsurer"));
    assert.ok(!missing.includes("insuranceHistory.terminatedByInsurer"));
  });

  it("doit dire le dossier complet quand toutes les réponses obligatoires sont là", () => {
    // alors
    assert.deepEqual(computeCompleteness(schema, completeData()), { ok: true, missing: [] });
  });

  it("doit rendre obligatoires les champs d'une condition quand elle est remplie", () => {
    // étant donné
    const data = { ...completeData(), "insuranceHistory.currentlyInsured": true };

    // alors
    assert.deepEqual(computeCompleteness(schema, data).missing, ["insuranceHistory.previousInsurer"]);
  });

  it("doit prendre 0 et false pour des réponses", () => {
    // alors
    assert.equal(isAnswered(0), true);
    assert.equal(isAnswered(false), true);
  });

  it("doit ne pas prendre un texte vide ou une valeur absente pour une réponse", () => {
    // alors
    assert.equal(isAnswered(""), false);
    assert.equal(isAnswered("  "), false);
    assert.equal(isAnswered(null), false);
    assert.equal(isAnswered(undefined), false);
  });

  it("doit prendre « l'assuré ne sait pas » et une valeur connue pour des réponses", () => {
    // alors
    assert.equal(isAnswered({ value: null, knowledge: "DECLARED_UNKNOWN" }), true);
    assert.equal(isAnswered({ value: 0, knowledge: "KNOWN" }), true);
  });

  it("doit ne pas prendre « inconnu », ou « connu » sans valeur, pour une réponse", () => {
    // alors
    assert.equal(isAnswered({ value: null, knowledge: "UNKNOWN" }), false);
    assert.equal(isAnswered({ value: null, knowledge: "KNOWN" }), false);
  });

  it("doit ne montrer une question conditionnelle que quand sa condition est remplie", () => {
    // étant donné
    const q = question("insuranceHistory.previousInsurer");

    // alors
    assert.equal(isQuestionVisible(q, {}), false);
    assert.equal(isQuestionVisible(q, { "insuranceHistory.currentlyInsured": false }), false);
    assert.equal(isQuestionVisible(q, { "insuranceHistory.currentlyInsured": true }), true);
  });
});

describe("Validation des réponses", () => {
  it("doit accepter les bons types", () => {
    // alors
    assert.equal(validateAnswer(question("client.lastName"), "Dupont"), null);
    assert.equal(validateAnswer(question("vehicle.fiscalPower"), 5), null);
    assert.equal(validateAnswer(question("insuranceHistory.currentlyInsured"), true), null);
    assert.equal(validateAnswer(question("client.birthDate"), "1985-03-12"), null);
    assert.equal(validateAnswer(question("vehicle.usage"), "prive"), null);
    assert.equal(validateAnswer(question("insuranceHistory.claimsCount"), { value: 2, knowledge: "KNOWN" }), null);
    assert.equal(validateAnswer(question("client.lastName"), null), null);
  });

  it("doit refuser les mauvais types et valeurs", () => {
    // alors
    assert.match(validateAnswer(question("vehicle.fiscalPower"), "5"), /nombre/);
    assert.match(validateAnswer(question("vehicle.fiscalPower"), Number.NaN), /nombre/);
    assert.match(validateAnswer(question("insuranceHistory.currentlyInsured"), "oui"), /oui ou non/);
    assert.match(validateAnswer(question("client.birthDate"), "12/03/1985"), /date/);
    assert.match(validateAnswer(question("client.birthDate"), "1985-13-45"), /date/);
    assert.match(validateAnswer(question("client.birthDate"), "1985-02-31"), /date/);
    assert.match(validateAnswer(question("vehicle.usage"), "spatial"), /choix invalide/);
    assert.match(validateAnswer(question("client.lastName"), 42), /texte/);
  });

  describe("étant donné un champ avec niveau de connaissance", () => {
    const q = question("insuranceHistory.claimsCount");

    it("doit refuser une réponse non structurée ou incohérente", () => {
      // alors
      assert.match(validateAnswer(q, 2), /niveau de connaissance/);
      assert.match(validateAnswer(q, { value: 2, knowledge: "AUTRE" }), /invalide/);
      assert.match(validateAnswer(q, { value: null, knowledge: "KNOWN" }), /manquante/);
    });

    it("doit accepter « l'assuré ne sait pas » sans valeur", () => {
      // alors
      assert.equal(validateAnswer(q, { value: null, knowledge: "DECLARED_UNKNOWN" }), null);
    });
  });

  it("doit retrouver une question par son chemin", () => {
    // alors
    assert.ok(question("client.lastName"));
  });

  it("doit ne trouver aucune question hors du modèle canonique", () => {
    // alors
    assert.equal(question("client.inconnu"), null);
    assert.equal(question("__proto__"), null);
  });
});

describe("quoteData", () => {
  it("doit conserver null, 0 et false, sans inventer de valeur", () => {
    // quand
    const quote = buildQuoteData(schema, {
      ...completeData(),
      "vehicle.vehicleValue": 0,
      "client.phone": "",
    });

    // alors
    assert.equal(quote["vehicle.vehicleValue"], 0);
    assert.equal(quote["insuranceHistory.currentlyInsured"], false);
    assert.equal(quote["client.phone"], null, "chaîne vide = non renseigné");
    assert.equal(quote["vehicle.purchaseDate"], null, "jamais demandé = null, pas de valeur par défaut");
  });

  it("doit conserver le niveau de connaissance des champs sensibles", () => {
    // quand
    const quote = buildQuoteData(schema, {
      ...completeData(),
      "insuranceHistory.claimsCount": { value: 2, knowledge: "KNOWN" },
      "insuranceHistory.seniority": { value: null, knowledge: "DECLARED_UNKNOWN" },
    });

    // alors
    assert.deepEqual(quote["insuranceHistory.claimsCount"], { value: 2, knowledge: "KNOWN" });
    assert.deepEqual(quote["insuranceHistory.seniority"], { value: null, knowledge: "DECLARED_UNKNOWN" });
    assert.deepEqual(quote["insuranceHistory.responsibleClaimsCount"], { value: null, knowledge: "UNKNOWN" });
  });

  it("doit écarter un champ masqué par une condition, même s’il a une valeur", () => {
    // quand
    const quote = buildQuoteData(schema, { ...completeData(), "insuranceHistory.previousInsurer": "Ancien assureur" });

    // alors
    assert.ok(!("insuranceHistory.previousInsurer" in quote));
  });

  it("doit garder un champ conditionnel quand sa condition est remplie", () => {
    // quand
    const insured = buildQuoteData(schema, {
      ...completeData(),
      "insuranceHistory.currentlyInsured": true,
      "insuranceHistory.previousInsurer": "Ancien assureur",
    });

    // alors
    assert.equal(insured["insuranceHistory.previousInsurer"], "Ancien assureur");
  });

  it("doit n'inclure aucun chemin hors du questionnaire du produit", () => {
    // quand
    const quote = buildQuoteData(schema, { ...completeData(), "driver.phone": "0600000000" });

    // alors
    assert.ok(!("driver.phone" in quote));
  });
});

describe("Machine à états", () => {
  it("doit autoriser les transitions prévues", () => {
    // alors
    assert.equal(isTransitionAllowed("brouillon", "complet"), true);
    assert.equal(isTransitionAllowed("complet", "brouillon"), true);
    assert.equal(isTransitionAllowed("complet", "besoin_valide"), true);
    assert.equal(isTransitionAllowed("proposition_envoyee", "souscrit"), true);
  });

  it("doit refuser les transitions interdites", () => {
    // alors
    assert.equal(isTransitionAllowed("brouillon", "tarification"), false);
    assert.equal(isTransitionAllowed("brouillon", "souscrit"), false);
    assert.equal(isTransitionAllowed("brouillon", "brouillon"), false);
    assert.equal(isTransitionAllowed("complet", "decision"), false);
  });

  it("doit ne laisser sortir aucun dossier d'un statut final", () => {
    // alors
    for (const final of ["souscrit", "refuse"]) {
      for (const target of ["brouillon", "complet", "tarification"]) {
        assert.equal(isTransitionAllowed(final, target), false, `${final} → ${target}`);
      }
    }
  });
});

describe("Référence du dossier", () => {
  it("doit suivre le format AAAA-NNNNNN", () => {
    // alors
    assert.equal(formatReference(2026, 123), "2026-000123");
    assert.equal(formatReference(2026, 1), "2026-000001");
    assert.equal(formatReference(2027, 1234567), "2027-1234567");
  });
});
