// Pré-remplissage du véhicule par sa plaque : normalisation de la plaque et réponses appliquées au dossier
// (sur le questionnaire Auto du catalogue).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { normalizeRegistration, prefillAnswers, supportsVehicleLookup, vehicleInfoToAnswers } = require("../lib/shared/index.js");
const { loadCatalog } = require("../lib/ops/catalog.js");

const schema = loadCatalog().catalog.products.find(p => p.id === "auto").questionnaireSchema;

describe("normalizeRegistration", () => {
  it("doit accepter une plaque SIV avec espaces, tirets, points ou minuscules", () => {
    // alors
    for (const raw of ["AB-123-CD", "ab123cd", " ab 123 cd ", "AB.123.CD"]) {
      assert.deepEqual(normalizeRegistration(raw), { format: "SIV", plate: "AB-123-CD" }, raw);
    }
  });

  it("doit refuser une plaque SIV avec les lettres I, O, U, le bloc « SS » ou les chiffres 000", () => {
    // alors
    for (const raw of ["AI-123-CD", "AB-123-OU", "SS-123-AB", "AB-123-SS", "AB-000-CD", "AB-12-CD"]) {
      assert.equal(normalizeRegistration(raw), null, raw);
    }
  });

  it("doit accepter une plaque FNI (ancien format) de métropole, de Corse ou d'outre-mer", () => {
    // alors
    assert.deepEqual(normalizeRegistration("1234 AB 75"), { format: "FNI", plate: "1234 AB 75" });
    assert.deepEqual(normalizeRegistration("12-abc-2a"), { format: "FNI", plate: "12 ABC 2A" });
    assert.deepEqual(normalizeRegistration("5 Z 974"), { format: "FNI", plate: "5 Z 974" });
  });

  it("doit refuser une plaque FNI au numéro 0 ou au département inconnu", () => {
    // alors
    assert.equal(normalizeRegistration("0 AB 75"), null);
    assert.equal(normalizeRegistration("12 AB 977"), null);
  });

  it("doit refuser ce qui n'est pas une chaîne courte", () => {
    // alors
    for (const raw of [null, undefined, 123, "", "AB-123-CD".repeat(3)]) {
      assert.equal(normalizeRegistration(raw), null, String(raw));
    }
  });
});

describe("vehicleInfoToAnswers", () => {
  it("doit ranger par chemin canonique, sans champ absent ou vide (jamais inventé)", () => {
    // alors
    assert.deepEqual(vehicleInfoToAnswers({ plate: "AB-123-CD", brand: "Renault", model: "", fiscalPower: 5 }), {
      "vehicle.brand": "Renault",
      "vehicle.fiscalPower": 5,
    });
  });
});

describe("supportsVehicleLookup", () => {
  const only = paths => [{ title: "S", questions: paths.map(p => ({ canonicalPath: p, label: p, type: "text", required: false })) }];

  it("doit proposer la recherche sur le questionnaire Auto, qui pose la plaque et des champs remplissables", () => {
    // alors
    assert.equal(supportsVehicleLookup(schema), true);
  });

  it("doit ne pas proposer la recherche sans la plaque, ou sans aucun champ remplissable", () => {
    // alors
    assert.equal(supportsVehicleLookup(only(["vehicle.brand"])), false);
    assert.equal(supportsVehicleLookup(only(["vehicle.registration", "vehicle.usage"])), false);
  });

  it("doit proposer la recherche dès que la plaque et un champ remplissable sont posés", () => {
    // alors
    assert.equal(supportsVehicleLookup(only(["vehicle.registration", "vehicle.model"])), true);
  });
});

describe("prefillAnswers", () => {
  describe("étant donné un véhicule trouvé par sa plaque", () => {
    const found = {
      "vehicle.brand": "Peugeot",
      "vehicle.model": "208",
      "vehicle.fiscalPower": 5,
      "vehicle.energyType": "essence",
      "vehicle.firstRegistrationDate": "2021-03-15",
    };

    it("doit remplir les questions vides du questionnaire", () => {
      // alors
      assert.deepEqual(prefillAnswers(schema, {}, found), found);
    });

    it("doit ne jamais écraser une réponse déjà saisie", () => {
      // quand
      const patch = prefillAnswers(schema, { "vehicle.brand": "Renault" }, found);

      // alors
      assert.equal("vehicle.brand" in patch, false);
      assert.equal(patch["vehicle.model"], "208");
    });
  });

  it("doit ignorer une valeur refusée par la question (choix inconnu) ou hors questionnaire", () => {
    // quand
    const patch = prefillAnswers(schema, {}, { "vehicle.energyType": "vapeur", "vehicle.unknown": "x", "vehicle.brand": null });

    // alors
    assert.deepEqual(patch, {});
  });
});
