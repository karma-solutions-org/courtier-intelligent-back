// Tarification : règles communes à l'app et aux Cloud Functions (lancement, clic final, champs manquants, offre manuelle, devis joint).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  autoSubmitFor,
  canLaunchQuoteJob,
  insurersForProduct,
  isOfferToReview,
  isQuoteDocumentPath,
  missingFieldQuestion,
  missingPaths,
  normalizeManualOffer,
  supportsProduct,
  validateManualOffer,
} = require("../lib/shared/index.js");

const CODES = ["RC", "VOL", "INC"];

const offer = overrides => ({
  quoteNumber: "D-1",
  premiumAnnual: 600,
  premiumMonthly: null,
  deductibles: {},
  guarantees: [],
  exclusions: [],
  ...overrides,
});

describe("canLaunchQuoteJob", () => {
  it("lance un job absent, relance un job échoué ou annulé", () => {
    assert.equal(canLaunchQuoteJob(null), true);
    assert.equal(canLaunchQuoteJob(undefined), true);
    assert.equal(canLaunchQuoteJob({ status: "failed" }), true);
    assert.equal(canLaunchQuoteJob({ status: "cancelled" }), true);
  });

  it("ne relance jamais un job pris en charge par l'extension ou terminé", () => {
    for (const status of ["requested", "analyzing", "needs_info", "filling", "awaiting_submit", "captured"]) {
      assert.equal(canLaunchQuoteJob({ status }), false, status);
    }
  });
});

describe("isOfferToReview", () => {
  it("seul un tarif lu par l'extension et pas encore vérifié est « à vérifier »", () => {
    assert.equal(isOfferToReview({ source: "auto", review: "pending" }), true);
    assert.equal(isOfferToReview({ source: "auto", review: "validated" }), false);
    assert.equal(isOfferToReview({ source: "manual", review: "pending" }), false);
    assert.equal(isOfferToReview(null), false);
  });
});

describe("assureurs d'un produit", () => {
  const insurers = [
    { id: "a", productsSupported: ["auto"] },
    { id: "b", productsSupported: ["auto", "habitation"] },
    { id: "c", productsSupported: ["habitation"] },
  ];

  it("supportsProduct", () => {
    assert.equal(supportsProduct(insurers[0], "auto"), true);
    assert.equal(supportsProduct(insurers[2], "auto"), false);
  });

  it("aucun choix du cabinet : tous les assureurs qui tarifent le produit", () => {
    assert.deepEqual(insurersForProduct(insurers, "auto", []).map(i => i.id), ["a", "b"]);
  });

  it("choix du cabinet : seulement les assureurs activés qui tarifent le produit", () => {
    assert.deepEqual(insurersForProduct(insurers, "auto", ["b", "c"]).map(i => i.id), ["b"]);
    assert.deepEqual(insurersForProduct(insurers, "vie", []), []);
  });
});

describe("autoSubmitFor (clic final automatique)", () => {
  const allowed = { id: "demo", autoSubmitAllowed: true };

  it("exige l'autorisation du catalogue ET le choix de l'admin du cabinet", () => {
    assert.equal(autoSubmitFor(allowed, ["demo"]), true);
    assert.equal(autoSubmitFor(allowed, []), false);
    assert.equal(autoSubmitFor(allowed, null), false);
    assert.equal(autoSubmitFor(allowed, undefined), false);
    assert.equal(autoSubmitFor({ id: "demo" }, ["demo"]), false);
    assert.equal(autoSubmitFor({ id: "demo", autoSubmitAllowed: false }, ["demo"]), false);
  });

  it("une valeur non booléenne du catalogue ne vaut pas autorisation", () => {
    assert.equal(autoSubmitFor({ id: "demo", autoSubmitAllowed: "true" }, ["demo"]), false);
  });
});

describe("champs manquants signalés par l'extension", () => {
  it("missingFieldQuestion : question toujours obligatoire, choix repris seulement s'il y en a", () => {
    assert.deepEqual(missingFieldQuestion({ canonicalPath: "driver.profession", label: "Profession", type: "text" }), {
      canonicalPath: "driver.profession",
      label: "Profession",
      type: "text",
      required: true,
    });
    const withChoices = missingFieldQuestion({
      canonicalPath: "vehicle.usage",
      label: "Usage",
      type: "choice",
      choices: [{ value: "prive", label: "Privé" }],
      required: false,
    });
    assert.equal(withChoices.required, true);
    assert.deepEqual(withChoices.choices, [{ value: "prive", label: "Privé" }]);
    assert.equal("choices" in missingFieldQuestion({ canonicalPath: "vehicle.usage", label: "U", type: "choice", choices: [] }), false);
  });

  it("missingPaths : sans doublon et seulement des chemins canoniques", () => {
    const fields = [
      { canonicalPath: "vehicle.brand" },
      { canonicalPath: "vehicle.brand" },
      { canonicalPath: "pas.un.chemin" },
      { canonicalPath: "__proto__" },
      { canonicalPath: "vehicle.model" },
    ];
    assert.deepEqual(missingPaths(fields), ["vehicle.brand", "vehicle.model"]);
  });
});

describe("validateManualOffer", () => {
  it("accepte une offre minimale (prime annuelle ou mensuelle)", () => {
    assert.deepEqual(validateManualOffer(offer(), CODES), []);
    assert.deepEqual(validateManualOffer(offer({ premiumAnnual: null, premiumMonthly: 50, quoteNumber: null }), CODES), []);
  });

  it("refuse ce qui n'est pas un objet", () => {
    for (const bad of [null, undefined, "offre", 12, []]) {
      assert.deepEqual(validateManualOffer(bad, CODES), ["Offre invalide."]);
    }
  });

  it("exige au moins une prime, positive, finie et plafonnée", () => {
    assert.ok(validateManualOffer(offer({ premiumAnnual: null }), CODES).includes("Renseignez la prime annuelle ou la prime mensuelle."));
    for (const premiumAnnual of [-1, Number.NaN, Number.POSITIVE_INFINITY, 10_000_001, "600"]) {
      assert.ok(
        validateManualOffer(offer({ premiumAnnual }), CODES).includes("Prime annuelle invalide (montant positif attendu)."),
        String(premiumAnnual),
      );
    }
    assert.deepEqual(validateManualOffer(offer({ premiumAnnual: 0 }), CODES), []);
  });

  it("contrôle le numéro de devis", () => {
    assert.equal(validateManualOffer(offer({ quoteNumber: "x".repeat(101) }), CODES).length, 1);
    assert.equal(validateManualOffer(offer({ quoteNumber: 42 }), CODES).length, 1);
    assert.deepEqual(validateManualOffer(offer({ quoteNumber: "x".repeat(100) }), CODES), []);
  });

  it("franchises : générale ou par garantie du référentiel, montants positifs", () => {
    assert.deepEqual(validateManualOffer(offer({ deductibles: { general: 300, VOL: 500 } }), CODES), []);
    assert.deepEqual(validateManualOffer(offer({ deductibles: { BRIS: 100 } }), CODES), ["Franchise : garantie inconnue (BRIS)."]);
    assert.deepEqual(validateManualOffer(offer({ deductibles: { VOL: -5 } }), CODES), ["Franchise « VOL » : montant positif attendu."]);
    assert.deepEqual(validateManualOffer(offer({ deductibles: [] }), CODES), ["Franchises invalides."]);
  });

  it("garanties : connues, sans doublon, avec inclusion, plafond et franchise valides", () => {
    const rc = { code: "RC", label: "RC", included: true, limit: null, deductible: null };
    assert.deepEqual(validateManualOffer(offer({ guarantees: [rc] }), CODES), []);
    assert.deepEqual(validateManualOffer(offer({ guarantees: [{ ...rc, code: "XX" }] }), CODES), ["Garanties : garantie inconnue."]);
    assert.deepEqual(validateManualOffer(offer({ guarantees: [rc, rc] }), CODES), ["Garanties : garantie en double."]);
    assert.deepEqual(validateManualOffer(offer({ guarantees: [{ ...rc, included: "oui" }] }), CODES), [
      "Garantie RC : incluse (oui/non), plafond et franchise (montants) attendus.",
    ]);
    assert.deepEqual(validateManualOffer(offer({ guarantees: "RC" }), CODES), ["Garanties : liste attendue."]);
    const tooMany = [rc, { ...rc, code: "VOL" }, { ...rc, code: "INC" }, { ...rc, code: "RC" }];
    assert.deepEqual(validateManualOffer(offer({ guarantees: tooMany }), CODES), ["Garanties : liste attendue."]);
  });

  it("exclusions : textes non vides, 30 au plus, 300 caractères au plus", () => {
    const message = "Exclusions : 30 textes de 300 caractères maximum.";
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["Conduite sans permis"] }), CODES), []);
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["  "] }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["x".repeat(301)] }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: Array(31).fill("x") }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: "aucune" }), CODES), [message]);
  });
});

describe("normalizeManualOffer", () => {
  const catalog = [{ code: "RC", label: "Responsabilité civile" }];

  it("numéro vide → null, libellés repris du référentiel, exclusions nettoyées", () => {
    const result = normalizeManualOffer(
      offer({
        quoteNumber: "   ",
        guarantees: [
          { code: "RC", label: "rc saisie", included: true, limit: 1000, deductible: null },
          { code: "VOL", label: "Vol", included: false, limit: null, deductible: null },
        ],
        exclusions: ["  Course  "],
        deductibles: { general: 200 },
      }),
      catalog,
    );
    assert.equal(result.quoteNumber, null);
    assert.equal(result.guarantees[0].label, "Responsabilité civile");
    assert.equal(result.guarantees[1].label, "Vol");
    assert.deepEqual(result.exclusions, ["Course"]);
    assert.deepEqual(result.deductibles, { general: 200 });
  });

  it("ne garde aucun champ en plus de ceux saisis", () => {
    const result = normalizeManualOffer({ ...offer({ quoteNumber: " D-2 " }), source: "auto", review: "validated" }, catalog);
    assert.equal(result.quoteNumber, "D-2");
    assert.deepEqual(Object.keys(result).sort(), ["deductibles", "exclusions", "guarantees", "premiumAnnual", "premiumMonthly", "quoteNumber"]);
  });
});

describe("isQuoteDocumentPath", () => {
  const prefix = "cabinets/c1/dossiers/d1/devis/";

  it("accepte un fichier du dossier des devis de CE dossier", () => {
    assert.equal(isQuoteDocumentPath(`${prefix}devis-allianz.pdf`, "c1", "d1"), true);
  });

  it("refuse un autre dossier, un sous-dossier, une remontée, un fichier caché ou un nom invalide", () => {
    for (const path of [
      "cabinets/c1/dossiers/d2/devis/a.pdf",
      "cabinets/c2/dossiers/d1/devis/a.pdf",
      `${prefix}sous/a.pdf`,
      `${prefix}../a.pdf`,
      `${prefix}.cache`,
      `${prefix}`,
      `${prefix}devis été.pdf`,
      `${prefix}${"a".repeat(201)}`,
      42,
      null,
    ]) {
      assert.equal(isQuoteDocumentPath(path, "c1", "d1"), false, String(path));
    }
  });
});
