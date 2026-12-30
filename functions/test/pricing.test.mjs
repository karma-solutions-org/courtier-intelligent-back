// Tarification : règles communes à l'app et aux Cloud Functions (lancement, clic final, champs manquants, offre manuelle, devis joint).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  autoSubmitFor,
  canLaunchQuoteJob,
  enabledInsurersFor,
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
  it("doit lancer un job absent, et relancer un job échoué ou annulé", () => {
    // alors
    assert.equal(canLaunchQuoteJob(null), true);
    assert.equal(canLaunchQuoteJob(undefined), true);
    assert.equal(canLaunchQuoteJob({ status: "failed" }), true);
    assert.equal(canLaunchQuoteJob({ status: "cancelled" }), true);
  });

  it("doit ne jamais relancer un job pris en charge par l'extension ou terminé", () => {
    // alors
    for (const status of ["requested", "analyzing", "needs_info", "filling", "awaiting_submit", "captured"]) {
      assert.equal(canLaunchQuoteJob({ status }), false, status);
    }
  });
});

describe("isOfferToReview", () => {
  it("doit marquer « à vérifier » un tarif lu par l'extension et pas encore vérifié", () => {
    // alors
    assert.equal(isOfferToReview({ source: "auto", review: "pending" }), true);
  });

  it("doit ne pas marquer « à vérifier » un tarif déjà vérifié, saisi à la main ou absent", () => {
    // alors
    assert.equal(isOfferToReview({ source: "auto", review: "validated" }), false);
    assert.equal(isOfferToReview({ source: "manual", review: "pending" }), false);
    assert.equal(isOfferToReview(null), false);
  });
});

describe("assureurs d'un produit", () => {
  describe("étant donné un assureur Auto, un assureur Auto et Habitation, et un assureur Habitation", () => {
    const insurers = [
      { id: "a", productsSupported: ["auto"] },
      { id: "b", productsSupported: ["auto", "habitation"] },
      { id: "c", productsSupported: ["habitation"] },
    ];

    it("doit dire si un assureur tarife le produit", () => {
      // alors
      assert.equal(supportsProduct(insurers[0], "auto"), true);
      assert.equal(supportsProduct(insurers[2], "auto"), false);
    });

    it("doit ne garder aucun assureur quand aucun n'est coché", () => {
      // alors
      assert.deepEqual(insurersForProduct(insurers, "auto", []), []);
    });

    it("doit ne garder que les assureurs activés qui tarifent le produit quand le cabinet a choisi", () => {
      // alors
      assert.deepEqual(insurersForProduct(insurers, "auto", ["b", "c"]).map(i => i.id), ["b"]);
    });

    it("doit ne garder aucun assureur quand aucun ne tarife le produit", () => {
      // alors
      assert.deepEqual(insurersForProduct(insurers, "vie", ["a", "b", "c"]), []);
    });
  });
});

describe("enabledInsurersFor (extranets cochés par produit)", () => {
  it("doit garder une liste propre à chaque produit", () => {
    // étant donné
    const cabinet = { insurersByProduct: { auto: ["a"], habitation: ["b"] } };

    // alors
    assert.deepEqual(enabledInsurersFor(cabinet, "auto"), ["a"]);
    assert.deepEqual(enabledInsurersFor(cabinet, "habitation"), ["b"]);
  });

  it("doit garder pour l'Auto, et lui seul, l'ancien choix d'un cabinet", () => {
    // étant donné
    const cabinet = { enabledInsurers: ["a"], insurersByProduct: { habitation: ["b"] } };

    // alors
    assert.deepEqual(enabledInsurersFor(cabinet, "auto"), ["a"]);
    assert.deepEqual(enabledInsurersFor({ enabledInsurers: ["a"] }, "habitation"), []);
  });

  it("doit oublier l'ancien choix quand le cabinet a choisi pour l'Auto, même si ce choix est vide", () => {
    // alors
    assert.deepEqual(enabledInsurersFor({ enabledInsurers: ["a"], insurersByProduct: { auto: [] } }, "auto"), []);
  });

  it("doit ne rendre aucun extranet quand rien n'est coché ou que la valeur n'est pas une liste", () => {
    // alors
    for (const cabinet of [null, undefined, {}, { enabledInsurers: [] }, { insurersByProduct: { auto: "a" } }]) {
      assert.deepEqual(enabledInsurersFor(cabinet, "auto"), []);
    }
  });
});

describe("autoSubmitFor (clic final automatique)", () => {
  describe("étant donné un assureur dont le catalogue autorise le clic final", () => {
    const allowed = { id: "demo", autoSubmitAllowed: true };

    it("doit cliquer quand l'admin du cabinet l'a choisi pour cet assureur", () => {
      // alors
      assert.equal(autoSubmitFor(allowed, ["demo"]), true);
    });

    it("doit ne pas cliquer quand l'admin du cabinet ne l'a pas choisi", () => {
      // alors
      assert.equal(autoSubmitFor(allowed, []), false);
      assert.equal(autoSubmitFor(allowed, null), false);
      assert.equal(autoSubmitFor(allowed, undefined), false);
    });
  });

  it("doit ne pas cliquer sans l'autorisation du catalogue, même quand l'admin du cabinet l'a choisi", () => {
    // alors
    assert.equal(autoSubmitFor({ id: "demo" }, ["demo"]), false);
    assert.equal(autoSubmitFor({ id: "demo", autoSubmitAllowed: false }, ["demo"]), false);
  });

  it("doit ne pas prendre une valeur non booléenne du catalogue pour une autorisation", () => {
    // alors
    assert.equal(autoSubmitFor({ id: "demo", autoSubmitAllowed: "true" }, ["demo"]), false);
  });
});

describe("champs manquants signalés par l'extension", () => {
  it("doit rendre obligatoire la question d'un champ manquant", () => {
    // alors
    assert.deepEqual(missingFieldQuestion({ canonicalPath: "driver.profession", label: "Profession", type: "text" }), {
      canonicalPath: "driver.profession",
      label: "Profession",
      type: "text",
      required: true,
    });
  });

  it("doit reprendre les choix du champ, et rester obligatoire même quand l'extension dit le contraire", () => {
    // quand
    const withChoices = missingFieldQuestion({
      canonicalPath: "vehicle.usage",
      label: "Usage",
      type: "choice",
      choices: [{ value: "prive", label: "Privé" }],
      required: false,
    });

    // alors
    assert.equal(withChoices.required, true);
    assert.deepEqual(withChoices.choices, [{ value: "prive", label: "Privé" }]);
  });

  it("doit ne pas mettre de choix quand la liste du champ est vide", () => {
    // alors
    assert.equal("choices" in missingFieldQuestion({ canonicalPath: "vehicle.usage", label: "U", type: "choice", choices: [] }), false);
  });

  it("doit ne garder que des chemins canoniques, sans doublon", () => {
    // étant donné
    const fields = [
      { canonicalPath: "vehicle.brand" },
      { canonicalPath: "vehicle.brand" },
      { canonicalPath: "pas.un.chemin" },
      { canonicalPath: "__proto__" },
      { canonicalPath: "vehicle.model" },
    ];

    // alors
    assert.deepEqual(missingPaths(fields), ["vehicle.brand", "vehicle.model"]);
  });
});

describe("validateManualOffer", () => {
  it("doit accepter une offre minimale, avec une prime annuelle ou mensuelle", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer(), CODES), []);
    assert.deepEqual(validateManualOffer(offer({ premiumAnnual: null, premiumMonthly: 50, quoteNumber: null }), CODES), []);
  });

  it("doit refuser ce qui n'est pas un objet", () => {
    // alors
    for (const bad of [null, undefined, "offre", 12, []]) {
      assert.deepEqual(validateManualOffer(bad, CODES), ["Offre invalide."]);
    }
  });

  it("doit refuser une offre sans aucune prime", () => {
    // alors
    assert.ok(validateManualOffer(offer({ premiumAnnual: null }), CODES).includes("Renseignez la prime annuelle ou la prime mensuelle."));
  });

  it("doit refuser une prime négative, infinie, trop élevée ou qui n'est pas un nombre", () => {
    // alors
    for (const premiumAnnual of [-1, Number.NaN, Number.POSITIVE_INFINITY, 10_000_001, "600"]) {
      assert.ok(
        validateManualOffer(offer({ premiumAnnual }), CODES).includes("Prime annuelle invalide (montant positif attendu)."),
        String(premiumAnnual),
      );
    }
  });

  it("doit accepter une prime de 0", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer({ premiumAnnual: 0 }), CODES), []);
  });

  it("doit refuser un numéro de devis de plus de 100 caractères ou qui n'est pas un texte", () => {
    // alors
    assert.equal(validateManualOffer(offer({ quoteNumber: "x".repeat(101) }), CODES).length, 1);
    assert.equal(validateManualOffer(offer({ quoteNumber: 42 }), CODES).length, 1);
  });

  it("doit accepter un numéro de devis de 100 caractères", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer({ quoteNumber: "x".repeat(100) }), CODES), []);
  });

  it("doit accepter une franchise générale ou par garantie du référentiel", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer({ deductibles: { general: 300, VOL: 500 } }), CODES), []);
  });

  it("doit refuser une franchise de garantie inconnue, un montant négatif ou une liste", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer({ deductibles: { BRIS: 100 } }), CODES), ["Franchise : garantie inconnue (BRIS)."]);
    assert.deepEqual(validateManualOffer(offer({ deductibles: { VOL: -5 } }), CODES), ["Franchise « VOL » : montant positif attendu."]);
    assert.deepEqual(validateManualOffer(offer({ deductibles: [] }), CODES), ["Franchises invalides."]);
  });

  describe("étant donné une garantie RC bien remplie", () => {
    const rc = { code: "RC", label: "RC", included: true, limit: null, deductible: null };

    it("doit l'accepter telle quelle", () => {
      // alors
      assert.deepEqual(validateManualOffer(offer({ guarantees: [rc] }), CODES), []);
    });

    it("doit refuser un code inconnu, un doublon ou une inclusion invalide", () => {
      // alors
      assert.deepEqual(validateManualOffer(offer({ guarantees: [{ ...rc, code: "XX" }] }), CODES), ["Garanties : garantie inconnue."]);
      assert.deepEqual(validateManualOffer(offer({ guarantees: [rc, rc] }), CODES), ["Garanties : garantie en double."]);
      assert.deepEqual(validateManualOffer(offer({ guarantees: [{ ...rc, included: "oui" }] }), CODES), [
        "Garantie RC : incluse (oui/non), plafond et franchise (montants) attendus.",
      ]);
    });

    it("doit refuser des garanties qui ne sont pas une liste, ou plus nombreuses que le référentiel", () => {
      // étant donné
      const tooMany = [rc, { ...rc, code: "VOL" }, { ...rc, code: "INC" }, { ...rc, code: "RC" }];

      // alors
      assert.deepEqual(validateManualOffer(offer({ guarantees: "RC" }), CODES), ["Garanties : liste attendue."]);
      assert.deepEqual(validateManualOffer(offer({ guarantees: tooMany }), CODES), ["Garanties : liste attendue."]);
    });
  });

  it("doit accepter une exclusion écrite en texte", () => {
    // alors
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["Conduite sans permis"] }), CODES), []);
  });

  it("doit refuser des exclusions vides, de plus de 300 caractères, à plus de 30, ou qui ne sont pas une liste", () => {
    // étant donné
    const message = "Exclusions : 30 textes de 300 caractères maximum.";

    // alors
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["  "] }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: ["x".repeat(301)] }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: Array(31).fill("x") }), CODES), [message]);
    assert.deepEqual(validateManualOffer(offer({ exclusions: "aucune" }), CODES), [message]);
  });
});

describe("normalizeManualOffer", () => {
  const catalog = [{ code: "RC", label: "Responsabilité civile" }];

  it("doit vider un numéro blanc, reprendre les libellés du référentiel et nettoyer les exclusions", () => {
    // quand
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

    // alors
    assert.equal(result.quoteNumber, null);
    assert.equal(result.guarantees[0].label, "Responsabilité civile");
    assert.equal(result.guarantees[1].label, "Vol");
    assert.deepEqual(result.exclusions, ["Course"]);
    assert.deepEqual(result.deductibles, { general: 200 });
  });

  it("doit ne garder aucun champ en plus de ceux saisis", () => {
    // quand
    const result = normalizeManualOffer({ ...offer({ quoteNumber: " D-2 " }), source: "auto", review: "validated" }, catalog);

    // alors
    assert.equal(result.quoteNumber, "D-2");
    assert.deepEqual(Object.keys(result).sort(), ["deductibles", "exclusions", "guarantees", "premiumAnnual", "premiumMonthly", "quoteNumber"]);
  });
});

describe("isQuoteDocumentPath", () => {
  const prefix = "cabinets/c1/dossiers/d1/devis/";

  it("doit accepter un fichier du dossier des devis de CE dossier", () => {
    // alors
    assert.equal(isQuoteDocumentPath(`${prefix}devis-allianz.pdf`, "c1", "d1"), true);
  });

  it("doit refuser un autre dossier, un sous-dossier, une remontée, un fichier caché ou un nom invalide", () => {
    // alors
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
