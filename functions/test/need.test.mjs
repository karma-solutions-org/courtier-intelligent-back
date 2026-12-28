// Analyse du besoin : validation, trace des modifications et suggestions (sur le référentiel Auto du catalogue).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  diffNeed,
  EMPTY_NEED,
  isNeedValidatable,
  normalizeNeed,
  suggestNeed,
  validateNeed,
} = require("../lib/shared/index.js");
const { loadCatalog } = require("../lib/ops/catalog.js");

const auto = loadCatalog().catalog.products.find(p => p.id === "auto");
const codes = auto.guaranteeCatalog.map(g => g.code);
const NOW = new Date("2026-10-09T12:00:00");

const need = overrides => ({ ...EMPTY_NEED, ...overrides });

describe("validateNeed", () => {
  it("doit accepter un besoin vide", () => {
    // alors
    assert.deepEqual(validateNeed(EMPTY_NEED, codes), []);
  });

  it("doit accepter un besoin complet", () => {
    // alors
    assert.deepEqual(
      validateNeed(
        need({
          coverageLevel: "tous_risques",
          budgetMax: 650,
          maxDeductible: 0,
          mandatoryGuarantees: ["RC", "VOL"],
          niceToHave: ["ASS"],
          notes: "RAS",
        }),
        codes,
      ),
      [],
    );
  });

  it("doit refuser un niveau de couverture ou des montants invalides", () => {
    // alors
    assert.match(validateNeed(need({ coverageLevel: "luxe" }), codes).join(), /couverture/);
    assert.match(validateNeed(need({ budgetMax: -1 }), codes).join(), /Budget/);
    assert.match(validateNeed(need({ maxDeductible: "300" }), codes).join(), /Franchise/);
    assert.match(validateNeed(need({ budgetMax: Number.NaN }), codes).join(), /Budget/);
  });

  it("doit accepter un budget de 0", () => {
    // alors
    assert.deepEqual(validateNeed(need({ budgetMax: 0 }), codes), [], "0 est un montant valide");
  });

  it("doit refuser une garantie inconnue, en double, ou à la fois indispensable et souhaitée", () => {
    // alors
    assert.match(validateNeed(need({ mandatoryGuarantees: ["ZZZ"] }), codes).join(), /inconnue \(ZZZ\)/);
    assert.match(validateNeed(need({ niceToHave: ["ASS", "ASS"] }), codes).join(), /double/);
    assert.match(validateNeed(need({ mandatoryGuarantees: ["VOL"], niceToHave: ["VOL"] }), codes).join(), /à la fois/);
  });

  it("doit refuser des garanties qui ne sont pas une liste", () => {
    // alors
    assert.match(validateNeed(need({ mandatoryGuarantees: "RC" }), codes).join(), /liste/);
  });

  it("doit refuser des notes trop longues", () => {
    // alors
    assert.match(validateNeed(need({ notes: "x".repeat(2001) }), codes).join(), /Notes/);
  });

  it("doit refuser un besoin qui n’est pas un objet", () => {
    // alors
    assert.deepEqual(validateNeed(null, codes), ["Couverture souhaitée invalide."]);
    assert.deepEqual(validateNeed([], codes), ["Couverture souhaitée invalide."]);
  });
});

describe("diffNeed (trace des modifications)", () => {
  describe("étant donné un besoin déjà enregistré", () => {
    const base = need({ coverageLevel: "tiers", budgetMax: 500, mandatoryGuarantees: ["RC", "DR"] });

    it("doit ne rien signaler quand seul l’ordre des garanties change", () => {
      // alors
      assert.deepEqual(
        diffNeed(base, need({ coverageLevel: "tiers", budgetMax: 500, mandatoryGuarantees: ["DR", "RC"] })),
        [],
      );
    });

    it("doit lister les champs modifiés", () => {
      // quand
      const changed = diffNeed(
        base,
        need({ coverageLevel: "tous_risques", budgetMax: 500, mandatoryGuarantees: ["RC"], notes: "client pressé" }),
      );

      // alors
      assert.deepEqual(changed.sort(), ["coverageLevel", "mandatoryGuarantees", "notes"]);
    });
  });

  it("doit ne rien signaler quand seuls les espaces des notes changent", () => {
    // alors
    assert.deepEqual(diffNeed(need({ notes: "a" }), need({ notes: "  a  " })), []);
    assert.deepEqual(diffNeed(need({ notes: null }), need({ notes: "   " })), []);
  });

  it("doit comparer avec un besoin vide quand c’est le premier enregistrement", () => {
    // alors
    assert.deepEqual(diffNeed(null, need({ budgetMax: 0 })), ["budgetMax"], "0 ≠ non renseigné");
    assert.deepEqual(diffNeed(null, EMPTY_NEED), []);
  });
});

describe("normalizeNeed / isNeedValidatable", () => {
  it("doit écarter les champs inconnus et trier les garanties", () => {
    // quand
    const normalized = normalizeNeed({ ...need({ mandatoryGuarantees: ["VOL", "RC"] }), extra: 1, validatedAt: "x" });

    // alors
    assert.deepEqual(normalized.mandatoryGuarantees, ["RC", "VOL"]);
    assert.ok(!("extra" in normalized) && !("validatedAt" in normalized));
  });

  it("doit ne pas laisser valider un besoin sans couverture ou sans aucune garantie", () => {
    // alors
    assert.equal(isNeedValidatable(null), false);
    assert.equal(isNeedValidatable({ coverageLevel: null }), false);
    assert.equal(isNeedValidatable({ coverageLevel: "tiers" }), false);
    assert.equal(isNeedValidatable({ coverageLevel: "tiers", mandatoryGuarantees: [], niceToHave: [] }), false);
  });

  it("doit laisser valider un besoin quand la couverture et au moins une garantie sont choisies", () => {
    // alors
    assert.equal(isNeedValidatable({ coverageLevel: "tiers", mandatoryGuarantees: ["RC"], niceToHave: [] }), true);
    assert.equal(isNeedValidatable({ coverageLevel: "tiers", mandatoryGuarantees: [], niceToHave: ["VOL"] }), true);
  });
});

describe("suggestNeed", () => {
  const suggest = (data, productId = "auto") => suggestNeed(productId, data, codes, NOW);

  it("doit suggérer tous risques et les garanties dommages quand le véhicule est récent", () => {
    // quand
    const s = suggest({ "vehicle.firstRegistrationDate": "2024-05-01" });

    // alors
    assert.equal(s.coverageLevel, "tous_risques");
    assert.deepEqual(s.mandatoryGuarantees.sort(), ["BDG", "DR", "DTC", "INC", "RC", "VOL"]);
    assert.ok(s.reasons.some(r => /récent \(2 ans\)/.test(r)));
  });

  it("doit suggérer tous risques quand le véhicule a une valeur élevée, même s’il est ancien", () => {
    // alors
    assert.equal(
      suggest({ "vehicle.firstRegistrationDate": "2012-01-01", "vehicle.vehicleValue": 30000 }).coverageLevel,
      "tous_risques",
    );
  });

  it("doit suggérer le tiers étendu quand le véhicule est d’âge moyen", () => {
    // alors
    assert.equal(suggest({ "vehicle.firstRegistrationDate": "2019-05-01" }).coverageLevel, "tiers_plus");
  });

  it("doit suggérer le tiers et ses seules garanties de base quand le véhicule est ancien", () => {
    // quand
    const old = suggest({ "vehicle.firstRegistrationDate": "2005-05-01" });

    // alors
    assert.equal(old.coverageLevel, "tiers");
    assert.deepEqual(old.mandatoryGuarantees.sort(), ["DR", "RC"]);
  });

  it("doit rendre le vol indispensable quand le véhicule stationne sur la voie publique", () => {
    // quand
    const s = suggest({ "vehicle.firstRegistrationDate": "2005-05-01", "vehicle.parkingType": "voie_publique" });

    // alors
    assert.ok(s.mandatoryGuarantees.includes("VOL"));
  });

  it("doit souhaiter les équipements et le véhicule de remplacement quand l’usage est professionnel", () => {
    // quand
    const s = suggest({ "vehicle.firstRegistrationDate": "2019-05-01", "vehicle.usage": "professionnel" });

    // alors
    assert.ok(s.niceToHave.includes("EQP") && s.niceToHave.includes("VRP"));
  });

  it("doit ne jamais suggérer une garantie à la fois indispensable et souhaitée", () => {
    // quand
    const s = suggest({ "vehicle.firstRegistrationDate": "2024-05-01", "vehicle.usage": "professionnel" });

    // alors
    assert.deepEqual(
      s.mandatoryGuarantees.filter(c => s.niceToHave.includes(c)),
      [],
    );
  });

  it("doit ne suggérer ni couverture (rien d’inventé) ni budget sans information sur le véhicule", () => {
    // quand
    const s = suggest({});

    // alors
    assert.equal(s.coverageLevel, null);
    assert.ok(!("budgetMax" in s) && !("maxDeductible" in s));
  });

  it("doit ignorer une date future ou invalide", () => {
    // alors
    assert.equal(suggest({ "vehicle.firstRegistrationDate": "2030-01-01" }).coverageLevel, null);
    assert.equal(suggest({ "vehicle.firstRegistrationDate": "hier" }).coverageLevel, null);
  });

  it("doit ne proposer que des garanties du référentiel du produit", () => {
    // quand
    const limited = suggestNeed("auto", { "vehicle.firstRegistrationDate": "2024-05-01" }, ["RC", "VOL"], NOW);

    // alors
    assert.deepEqual(limited.mandatoryGuarantees.sort(), ["RC", "VOL"]);
  });

  it("doit ne rien proposer pour un autre produit que l’auto", () => {
    // alors
    assert.deepEqual(suggest({ "vehicle.firstRegistrationDate": "2024-05-01" }, "habitation"), {
      coverageLevel: null,
      mandatoryGuarantees: [],
      niceToHave: [],
      reasons: [],
    });
  });

  it("doit produire une suggestion qui est un besoin valide", () => {
    // quand
    const s = suggest({
      "vehicle.firstRegistrationDate": "2024-05-01",
      "vehicle.usage": "professionnel",
      "vehicle.parkingType": "voie_publique",
    });

    // alors
    assert.deepEqual(
      validateNeed(
        {
          ...EMPTY_NEED,
          coverageLevel: s.coverageLevel,
          mandatoryGuarantees: s.mandatoryGuarantees,
          niceToHave: s.niceToHave,
        },
        codes,
      ),
      [],
    );
  });
});
