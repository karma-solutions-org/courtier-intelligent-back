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
  it("SIV : accepte espaces, tirets, points et minuscules", () => {
    for (const raw of ["AB-123-CD", "ab123cd", " ab 123 cd ", "AB.123.CD"]) {
      assert.deepEqual(normalizeRegistration(raw), { format: "SIV", plate: "AB-123-CD" }, raw);
    }
  });

  it("SIV : refuse les lettres I, O, U, le bloc « SS » et les chiffres 000", () => {
    for (const raw of ["AI-123-CD", "AB-123-OU", "SS-123-AB", "AB-123-SS", "AB-000-CD", "AB-12-CD"]) {
      assert.equal(normalizeRegistration(raw), null, raw);
    }
  });

  it("FNI : ancien format, départements métropole, Corse et outre-mer", () => {
    assert.deepEqual(normalizeRegistration("1234 AB 75"), { format: "FNI", plate: "1234 AB 75" });
    assert.deepEqual(normalizeRegistration("12-abc-2a"), { format: "FNI", plate: "12 ABC 2A" });
    assert.deepEqual(normalizeRegistration("5 Z 974"), { format: "FNI", plate: "5 Z 974" });
    assert.equal(normalizeRegistration("0 AB 75"), null);
    assert.equal(normalizeRegistration("12 AB 977"), null);
  });

  it("refuse ce qui n'est pas une chaîne courte", () => {
    for (const raw of [null, undefined, 123, "", "AB-123-CD".repeat(3)]) {
      assert.equal(normalizeRegistration(raw), null, String(raw));
    }
  });
});

describe("vehicleInfoToAnswers", () => {
  it("range par chemin canonique, sans champ absent ou vide (jamais inventé)", () => {
    assert.deepEqual(vehicleInfoToAnswers({ plate: "AB-123-CD", brand: "Renault", model: "", fiscalPower: 5 }), {
      "vehicle.brand": "Renault",
      "vehicle.fiscalPower": 5,
    });
  });
});

describe("supportsVehicleLookup", () => {
  it("le questionnaire Auto pose la plaque et des champs que la recherche sait remplir", () => {
    assert.equal(supportsVehicleLookup(schema), true);
  });

  it("sans la plaque, ou sans aucun champ remplissable : pas de recherche", () => {
    const only = paths => [{ title: "S", questions: paths.map(p => ({ canonicalPath: p, label: p, type: "text", required: false })) }];
    assert.equal(supportsVehicleLookup(only(["vehicle.brand"])), false);
    assert.equal(supportsVehicleLookup(only(["vehicle.registration", "vehicle.usage"])), false);
    assert.equal(supportsVehicleLookup(only(["vehicle.registration", "vehicle.model"])), true);
  });
});

describe("prefillAnswers", () => {
  const found = {
    "vehicle.brand": "Peugeot",
    "vehicle.model": "208",
    "vehicle.fiscalPower": 5,
    "vehicle.energyType": "essence",
    "vehicle.firstRegistrationDate": "2021-03-15",
  };

  it("remplit les questions vides du questionnaire", () => {
    assert.deepEqual(prefillAnswers(schema, {}, found), found);
  });

  it("n'écrase jamais une réponse déjà saisie", () => {
    const patch = prefillAnswers(schema, { "vehicle.brand": "Renault" }, found);
    assert.equal("vehicle.brand" in patch, false);
    assert.equal(patch["vehicle.model"], "208");
  });

  it("ignore une valeur refusée par la question (choix inconnu) ou hors questionnaire", () => {
    const patch = prefillAnswers(schema, {}, { "vehicle.energyType": "vapeur", "vehicle.unknown": "x", "vehicle.brand": null });
    assert.deepEqual(patch, {});
  });
});
