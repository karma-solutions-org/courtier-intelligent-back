// Documents des dossiers (E12) : contrôle de la réponse de l'IA (OCR), chemins Storage, noms de fichiers.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildDetectOcrPrompt,
  buildOcrPrompt,
  isDossierDocumentType,
  isAnalyzableDocumentType,
  isDossierDocumentPath,
  ocrQuestions,
  parseDetectedType,
  parseOcrResponse,
  safeDocumentFileName,
} = require("../lib/shared/index.js");

const SCHEMA = [
  {
    title: "Véhicule",
    questions: [
      { canonicalPath: "vehicle.registration", label: "Immatriculation", type: "text", required: true },
      { canonicalPath: "vehicle.brand", label: "Marque", type: "text", required: true },
      {
        canonicalPath: "vehicle.firstRegistrationDate",
        label: "1re mise en circulation",
        type: "date",
        required: true,
      },
      { canonicalPath: "vehicle.fiscalPower", label: "Puissance fiscale", type: "number", required: false },
      {
        canonicalPath: "vehicle.vehicleType",
        label: "Type",
        type: "choice",
        required: true,
        choices: [{ value: "VP", label: "Voiture" }],
      },
    ],
  },
  {
    title: "Conducteur",
    questions: [{ canonicalPath: "driver.licenseDate", label: "Date du permis", type: "date", required: true }],
  },
  {
    title: "Historique",
    questions: [
      {
        canonicalPath: "insuranceHistory.bonusMalus",
        label: "Bonus-malus",
        type: "number",
        required: true,
        withKnowledge: true,
      },
    ],
  },
];

const response = fields => JSON.stringify({ fields });

describe("parseOcrResponse", () => {
  it("doit garder les champs canoniques du type de document, valeurs validées et confiance bornée", () => {
    // quand
    const fields = parseOcrResponse(
      response([
        { canonicalPath: "vehicle.registration", value: " AB-123-CD ", confidence: 0.97 },
        { canonicalPath: "vehicle.fiscalPower", value: "7", confidence: 1.4 },
        { canonicalPath: "vehicle.firstRegistrationDate", value: "2019-03-12", confidence: -2 },
        { canonicalPath: "vehicle.vehicleType", value: "VP" },
      ]),
      "carte_grise",
      SCHEMA,
    );

    // alors
    assert.deepEqual(fields, [
      { canonicalPath: "vehicle.registration", value: "AB-123-CD", confidence: 0.97 },
      { canonicalPath: "vehicle.fiscalPower", value: 7, confidence: 1 },
      { canonicalPath: "vehicle.firstRegistrationDate", value: "2019-03-12", confidence: 0 },
      { canonicalPath: "vehicle.vehicleType", value: "VP", confidence: 0 },
    ]);
  });

  it("doit écarter les chemins hors modèle, hors type de document ou hors questionnaire", () => {
    // quand
    const fields = parseOcrResponse(
      response([
        { canonicalPath: "vehicle.color", value: "rouge", confidence: 0.9 },
        { canonicalPath: "driver.licenseDate", value: "2010-01-01", confidence: 0.9 },
        { canonicalPath: "vehicle.model", value: "Clio", confidence: 0.9 },
        { canonicalPath: "client.lastName", value: "Dupont", confidence: 0.9 },
      ]),
      "carte_grise",
      SCHEMA,
    );

    // alors
    assert.deepEqual(fields, []);
  });

  it("doit ne rien inventer : valeurs vides ou invalides écartées, doublons ignorés", () => {
    // quand
    const fields = parseOcrResponse(
      response([
        { canonicalPath: "vehicle.brand", value: "", confidence: 0.9 },
        { canonicalPath: "vehicle.registration", value: null, confidence: 0.9 },
        { canonicalPath: "vehicle.firstRegistrationDate", value: "31/02/2019", confidence: 0.9 },
        { canonicalPath: "vehicle.vehicleType", value: "Camion", confidence: 0.9 },
        { canonicalPath: "vehicle.fiscalPower", value: "sept", confidence: 0.9 },
        { canonicalPath: "vehicle.brand", value: "Renault", confidence: 0.6 },
        { canonicalPath: "vehicle.brand", value: "Peugeot", confidence: 0.9 },
        "texte",
        null,
      ]),
      "carte_grise",
      SCHEMA,
    );

    // alors
    assert.deepEqual(fields, [{ canonicalPath: "vehicle.brand", value: "Renault", confidence: 0.6 }]);
  });

  it("doit mettre un champ avec niveau de connaissance au format { value, knowledge }", () => {
    // quand
    const fields = parseOcrResponse(
      "```json\n" +
        response([{ canonicalPath: "insuranceHistory.bonusMalus", value: "0,85", confidence: 0.9 }]) +
        "\n```",
      "releve_information",
      SCHEMA,
    );

    // alors
    assert.deepEqual(fields, [
      { canonicalPath: "insuranceHistory.bonusMalus", value: { value: 0.85, knowledge: "KNOWN" }, confidence: 0.9 },
    ]);
  });

  it("doit renvoyer null quand la réponse est inexploitable", () => {
    // alors
    assert.equal(parseOcrResponse("Je ne peux pas lire ce document.", "permis", SCHEMA), null);
    assert.equal(parseOcrResponse('{"champs": []}', "permis", SCHEMA), null);
    assert.equal(parseOcrResponse("{pas du json}", "permis", SCHEMA), null);
  });

  it("doit ne jamais rien proposer pour un document « autre »", () => {
    // alors
    assert.deepEqual(
      parseOcrResponse(
        response([{ canonicalPath: "vehicle.brand", value: "Renault", confidence: 1 }]),
        "autre",
        SCHEMA,
      ),
      [],
    );
  });

  it("doit permettre l'analyse d'une carte grise, pas d'un document « autre » ni d'un devis", () => {
    // alors
    assert.equal(isAnalyzableDocumentType("autre"), false);
    assert.equal(isAnalyzableDocumentType("carte_grise"), true);
    assert.equal(isAnalyzableDocumentType("devis"), false);
  });
});

describe("consigne et questions OCR", () => {
  it("doit ne demander que les champs du questionnaire lisibles sur le document", () => {
    // quand
    const questions = ocrQuestions(SCHEMA, "permis");

    // alors
    assert.deepEqual(
      questions.map(q => q.canonicalPath),
      ["driver.licenseDate"],
    );

    // quand
    const prompt = buildOcrPrompt("permis", questions);

    // alors
    assert.match(prompt, /driver\.licenseDate/);
    assert.doesNotMatch(prompt, /vehicle\./);
  });
});

describe("chemins et noms de fichiers", () => {
  it("doit accepter un fichier du dossier des documents de CE dossier", () => {
    // alors
    assert.equal(isDossierDocumentPath("cabinets/A/dossiers/d1/documents/carte-grise.pdf", "A", "d1"), true);
  });

  it("doit refuser un autre dossier, une remontée de chemin, un fichier caché ou un sous-dossier", () => {
    // alors
    assert.equal(isDossierDocumentPath("cabinets/A/dossiers/d2/documents/carte-grise.pdf", "A", "d1"), false);
    assert.equal(isDossierDocumentPath("cabinets/A/dossiers/d1/documents/../devis/x.pdf", "A", "d1"), false);
    assert.equal(isDossierDocumentPath("cabinets/A/dossiers/d1/documents/.cache", "A", "d1"), false);
    assert.equal(isDossierDocumentPath("cabinets/A/dossiers/d1/documents/a/b.pdf", "A", "d1"), false);
  });

  it("doit rendre un nom de fichier sûr", () => {
    // alors
    assert.equal(safeDocumentFileName("Carte grise été 2024.PDF"), "Carte-grise-ete-2024.PDF");
    assert.equal(safeDocumentFileName("../../etc/passwd"), "etc-passwd");
    assert.equal(safeDocumentFileName("***"), "document");
  });
});

describe("détection du type de document", () => {
  it("doit ne reconnaître que les types connus (isDossierDocumentType)", () => {
    // alors
    assert.equal(isDossierDocumentType("carte_grise"), true);
    assert.equal(isDossierDocumentType("autre"), true);
    assert.equal(isDossierDocumentType("passeport"), false);
    assert.equal(isDossierDocumentType(null), false);
  });

  it("doit lister les types proposés, « autre » et la consigne de chacun (buildDetectOcrPrompt)", () => {
    // quand
    const prompt = buildDetectOcrPrompt({ carte_grise: ocrQuestions(SCHEMA, "carte_grise") });

    // alors
    assert.match(prompt, /"carte_grise"/);
    assert.match(prompt, /"autre" : tout autre document/);
    assert.match(prompt, /### Si "carte_grise"/);
    assert.doesNotMatch(prompt, /### Si "permis"/);
  });

  it("doit lire le type dans un JSON entouré de texte (parseDetectedType)", () => {
    // alors
    assert.equal(parseDetectedType('```json\n{"documentType":"permis","fields":[]}\n```'), "permis");
  });

  it("doit renvoyer null quand le type est inconnu, ou le JSON cassé ou absent (parseDetectedType)", () => {
    // alors
    assert.equal(parseDetectedType('{"documentType":"passeport"}'), null);
    assert.equal(parseDetectedType("{documentType: permis"), null);
    assert.equal(parseDetectedType("aucun json"), null);
  });
});

describe("Civilité dans la consigne de lecture", () => {
  it("doit être lue sur le sexe imprimé de la carte d'identité, jamais devinée ailleurs", () => {
    // étant donné
    const questions = [{ canonicalPath: "extra.civilite", label: "Civilité", type: "text" }];

    // alors
    assert.match(buildOcrPrompt("cin", questions), /Civilité.*sexe imprimé/);
    assert.match(buildOcrPrompt("permis", questions), /Ne devine jamais .*civilité \(sauf sexe imprimé/);
  });
});

describe("parseOcrResponse : valeur recopiée comme elle est imprimée", () => {
  const FULL = [
    {
      title: "Tout",
      questions: [
        { canonicalPath: "vehicle.firstRegistrationDate", label: "1re mise en circulation", type: "date" },
        { canonicalPath: "vehicle.fiscalPower", label: "Puissance fiscale", type: "number" },
        { canonicalPath: "vehicle.vehicleValue", label: "Valeur", type: "number" },
        {
          canonicalPath: "vehicle.energyType",
          label: "Énergie",
          type: "choice",
          choices: [
            { value: "essence", label: "Essence" },
            { value: "diesel", label: "Diesel" },
            { value: "hybride_rechargeable", label: "Hybride rechargeable" },
          ],
        },
        { canonicalPath: "extra.premiere_main", label: "Première main ?", type: "boolean" },
        { canonicalPath: "vehicle.model", label: "Modèle", type: "text" },
      ],
    },
  ];
  /** Valeur retenue pour un champ de la carte grise, ou `undefined` si elle est écartée. */
  const read = (canonicalPath, value) =>
    parseOcrResponse(response([{ canonicalPath, value, confidence: 0.9 }]), "carte_grise", FULL)[0]?.value;

  it("doit comprendre une date française, à quatre ou deux chiffres d'année", () => {
    // alors
    assert.equal(read("vehicle.firstRegistrationDate", "16/10/1985"), "1985-10-16");
    assert.equal(read("vehicle.firstRegistrationDate", "22.02.07"), "2007-02-22");
    assert.equal(read("vehicle.firstRegistrationDate", "01/06/99"), "1999-06-01");
  });

  it("doit écarter une date qui n'existe pas, ou dont le siècle est ambigu", () => {
    // étant donné
    const inFiveYears = String((new Date().getFullYear() + 5) % 100).padStart(2, "0");

    // alors
    assert.equal(read("vehicle.firstRegistrationDate", "31/02/2019"), undefined);
    assert.equal(read("vehicle.firstRegistrationDate", `01/01/${inFiveYears}`), undefined);
  });

  it("doit comprendre un nombre écrit avec son unité ou ses espaces, et écarter un texte à plusieurs nombres", () => {
    // alors
    assert.equal(read("vehicle.fiscalPower", "5 CV"), 5);
    assert.equal(read("vehicle.vehicleValue", "15 000 €"), 15000);
    assert.equal(read("vehicle.vehicleValue", "12 500,50"), 12500.5);
    assert.equal(read("vehicle.fiscalPower", "5 à 7 CV"), undefined);
  });

  it("doit reconnaître un choix par son libellé ou un synonyme exact, jamais par ressemblance", () => {
    // alors
    assert.equal(read("vehicle.energyType", "Diesel"), "diesel");
    assert.equal(read("vehicle.energyType", "GAZOLE"), "diesel");
    assert.equal(read("vehicle.energyType", "Hybride rechargeable"), "hybride_rechargeable");
    assert.equal(read("vehicle.energyType", "EE"), "hybride_rechargeable");
    assert.equal(read("vehicle.energyType", "Diesel ou essence"), undefined);
  });

  it("doit comprendre Oui et Non, et garder en texte un modèle écrit en chiffres", () => {
    // alors
    assert.equal(read("extra.premiere_main", "Oui"), true);
    assert.equal(read("extra.premiere_main", "non"), false);
    assert.equal(read("extra.premiere_main", "peut-être"), undefined);
    assert.equal(read("vehicle.model", 308), "308");
  });

  it("doit lire une confiance écrite entre guillemets", () => {
    // quand
    const fields = parseOcrResponse(
      response([{ canonicalPath: "vehicle.model", value: "308", confidence: "0.95" }]),
      "carte_grise",
      FULL,
    );

    // alors
    assert.equal(fields[0].confidence, 0.95);
  });

  it("doit garder les champs complets et le type d'une réponse coupée avant la fin", () => {
    // étant donné
    const cut =
      '{"documentType":"carte_grise","fields":[{"canonicalPath":"vehicle.model","value":"308","confidence":0.9},' +
      '{"canonicalPath":"vehicle.fiscalPower","value":5,"confidence":0.9},{"canonicalPath":"vehicle.energyType","val';

    // alors
    assert.equal(parseDetectedType(cut), "carte_grise");
    assert.deepEqual(
      parseOcrResponse(cut, "carte_grise", FULL).map(f => [f.canonicalPath, f.value]),
      [
        ["vehicle.model", "308"],
        ["vehicle.fiscalPower", 5],
      ],
    );
  });
});
