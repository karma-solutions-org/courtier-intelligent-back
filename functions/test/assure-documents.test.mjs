// Pièces des clients (CIN, Kbis) : contrôle de la réponse de l'IA et chemins du dépôt provisoire.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildAssureOcrPrompt,
  dossierTypeForAssureDocument,
  parseAssureClassifyResponse,
  isAssureImportPath,
  isAssureReadableType,
  parseAssureOcrResponse,
} = require("../lib/shared/index.js");

describe("Lecture d’une pièce de client", () => {
  it("doit garder les champs d’une CIN au bon format", () => {
    // quand
    const values = parseAssureOcrResponse(
      '```json\n{"civilite":"Mme","firstName":" Marie ","lastName":"Durand","birthDate":"1990-04-12","postalCode":"75002","city":"Paris"}\n```',
      "cin",
    );

    // alors
    assert.deepEqual(values, {
      civilite: "Mme",
      firstName: "Marie",
      lastName: "Durand",
      birthDate: "1990-04-12",
      postalCode: "75002",
      city: "Paris",
    });
  });

  it("doit écarter les valeurs invalides au lieu de les inventer", () => {
    // quand
    const values = parseAssureOcrResponse(
      '{"civilite":"Dr","firstName":"","birthDate":"2999-01-01","postalCode":"7500","siret":"12345678901234"}',
      "cin",
    );

    // alors
    assert.deepEqual(values, {}, "civilité hors liste, date future, code postal tronqué, SIRET sur une CIN");
  });

  it("doit comprendre une civilité, une date et un code postal recopiés comme ils sont imprimés", () => {
    // quand
    const values = parseAssureOcrResponse(
      '{"civilite":"F","firstName":"Marie","birthDate":"12/04/1990","postalCode":"75 002"}',
      "cin",
    );

    // alors
    assert.deepEqual(values, { firstName: "Marie", postalCode: "75002", civilite: "Mme", birthDate: "1990-04-12" });
  });

  it("doit lire raison sociale et SIRET sur un Kbis, sans date de naissance", () => {
    // quand
    const values = parseAssureOcrResponse(
      '{"companyName":"Dupont SARL","siret":"123 456 789 01234","birthDate":"1980-01-01"}',
      "kbis",
    );

    // alors
    assert.deepEqual(values, { companyName: "Dupont SARL", siret: "12345678901234" });
  });

  it("doit renvoyer null quand la réponse est inexploitable", () => {
    // alors
    assert.equal(parseAssureOcrResponse("Document illisible.", "cin"), null);
  });

  it("doit ne jamais demander email ni téléphone dans la consigne", () => {
    // quand
    const prompt = buildAssureOcrPrompt("cin");

    // alors
    assert.ok(!/email|phone|téléphone/i.test(prompt));
  });
});

describe("Dépôt provisoire", () => {
  it("doit accepter le dépôt du courtier", () => {
    // alors
    assert.equal(isAssureImportPath("cabinets/c1/imports/u1/123-cin.pdf", "c1", "u1"), true);
  });

  it("doit refuser le dépôt d’un autre courtier ou d’un autre cabinet, et un sous-dossier", () => {
    // alors
    assert.equal(isAssureImportPath("cabinets/c1/imports/u2/123-cin.pdf", "c1", "u1"), false);
    assert.equal(isAssureImportPath("cabinets/c1/imports/u1/../x.pdf", "c1", "u1"), false);
    assert.equal(isAssureImportPath("cabinets/c2/imports/u1/a.pdf", "c1", "u1"), false);
  });
});

describe("Pièces reprises dans les dossiers", () => {
  it("doit lire CIN, Kbis, permis et carte grise pour la fiche, pas le relevé", () => {
    // alors
    assert.equal(isAssureReadableType("cin"), true);
    assert.equal(isAssureReadableType("kbis"), true);
    assert.equal(isAssureReadableType("permis"), true);
    assert.equal(isAssureReadableType("carte_grise"), true);
    assert.equal(isAssureReadableType("releve_information"), false);
  });

  it("doit donner le type du document du dossier", () => {
    // alors
    assert.equal(dossierTypeForAssureDocument("carte_grise"), "carte_grise");
    assert.equal(dossierTypeForAssureDocument("permis"), "permis");
    assert.equal(dossierTypeForAssureDocument("cin"), "cin");
  });

  it("doit ne pas reprendre le Kbis dans le dossier", () => {
    // alors
    assert.equal(dossierTypeForAssureDocument("kbis"), null);
  });
});

describe("Type d’une pièce reconnu par l’IA", () => {
  it("doit garder un type connu", () => {
    // alors
    assert.equal(parseAssureClassifyResponse('```json\n{"type":"carte_grise"}\n```'), "carte_grise");
  });

  it("doit renvoyer null quand le type est inconnu ou la réponse illisible", () => {
    // alors
    assert.equal(parseAssureClassifyResponse('{"type":"passeport"}'), null);
    assert.equal(parseAssureClassifyResponse("pas de json"), null);
  });
});

describe("Identité lue sur un permis ou une carte grise", () => {
  it("doit lire nom, prénom et date de naissance sur un permis, jamais d’adresse", () => {
    // quand
    const values = parseAssureOcrResponse(
      '{"lastName":"Laabidi","firstName":"Helmi","birthDate":"1985-10-16","city":"Tunis"}',
      "permis",
    );

    // alors
    assert.deepEqual(values, { lastName: "Laabidi", firstName: "Helmi", birthDate: "1985-10-16" });
  });

  it("doit lire titulaire et adresse sur une carte grise, sans date de naissance", () => {
    // quand
    const values = parseAssureOcrResponse(
      '{"lastName":"Laabidi","firstName":"Helmi","street":"225 Boulevard Paul Claudel","postalCode":"13010","city":"Marseille","birthDate":"1985-10-16"}',
      "carte_grise",
    );

    // alors
    assert.deepEqual(values, {
      lastName: "Laabidi",
      firstName: "Helmi",
      street: "225 Boulevard Paul Claudel",
      postalCode: "13010",
      city: "Marseille",
    });
  });
});
