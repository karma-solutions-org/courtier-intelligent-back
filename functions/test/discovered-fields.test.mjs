// Champs découverts sur les extranets : filtre, fusion des doublons, création des questions.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  isCanonicalPath,
  isRelevantField,
  mergeDiscoveredFields,
  schemaForCabinet,
  DISCOVERED_SECTION_TITLE,
} = require("../lib/shared/index.js");

const SCHEMA = [
  {
    title: "Véhicule",
    questions: [{ canonicalPath: "vehicle.brand", label: "Marque", type: "text", required: true }],
  },
];
const field = (label, extra = {}) => ({
  fieldKey: `text:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  label,
  kind: "text",
  inputType: "text",
  name: null,
  section: null,
  options: [],
  ...extra,
});
const A = { insurerId: "assureur-a", origin: "https://extranet-a.fr" };
const B = { insurerId: "assureur-b", origin: "https://extranet-b.fr" };

describe("Champs découverts", () => {
  it("doit créer une question facultative dans « Questions des assureurs »", () => {
    // quand
    const { schema, added, mapping } = mergeDiscoveredFields(
      SCHEMA,
      [field("Kilométrage annuel :", { kind: "number", inputType: "number" })],
      A,
    );

    // alors
    assert.equal(added.length, 1);
    const section = schema.at(-1);
    assert.equal(section.title, DISCOVERED_SECTION_TITLE);
    assert.equal(section.discovered, true);
    assert.deepEqual(section.questions[0], {
      canonicalPath: "extra.kilometrage_annuel",
      label: "Kilométrage annuel",
      type: "number",
      required: false,
      discoveredOn: [{ ...A, fieldKey: "text:kilom-trage-annuel-", required: false }],
    });
    assert.equal(mapping["text:kilom-trage-annuel-"], "extra.kilometrage_annuel");
    assert.ok(isCanonicalPath("extra.kilometrage_annuel"));
    assert.equal(SCHEMA.length, 1, "le questionnaire reçu n’est pas modifié");
  });

  it("doit fusionner le même champ vu chez un autre assureur (ordre des mots, accents, articles)", () => {
    // étant donné
    const first = mergeDiscoveredFields(SCHEMA, [field("Kilométrage annuel")], A);

    // quand
    const second = mergeDiscoveredFields(first.schema, [field("Le kilometrage annuel *", { fieldKey: "text:km" })], B);

    // alors
    assert.equal(second.added.length, 0);
    const question = second.schema.at(-1).questions[0];
    assert.deepEqual(
      question.discoveredOn.map(s => s.insurerId),
      ["assureur-a", "assureur-b"],
    );
    assert.equal(second.mapping["text:km"], "extra.kilometrage_annuel");
  });

  it("doit rattacher à une question existante de la liste fermée au lieu d’en créer une", () => {
    // quand
    const { added, mapping } = mergeDiscoveredFields(SCHEMA, [field("Marque", { fieldKey: "text:mq" })], A);

    // alors
    assert.equal(added.length, 0);
    assert.equal(mapping["text:mq"], "vehicle.brand");
  });

  it("doit ignorer captcha, mot de passe, CGU, newsletter, champs cachés", () => {
    // alors
    for (const f of [
      field("Recopiez le captcha"),
      field("Mot de passe", { inputType: "password" }),
      field("J'accepte les CGU", { kind: "checkbox", inputType: "checkbox" }),
      field("Recevoir la newsletter"),
      field("Jeton", { inputType: "hidden" }),
    ]) {
      assert.equal(isRelevantField(f), false, f.label);
    }
  });

  it("doit ne créer aucune question pour un champ ignoré", () => {
    // alors
    assert.equal(mergeDiscoveredFields(SCHEMA, [field("Recopiez le captcha")], A).added.length, 0);
  });

  it("doit faire d’une liste un choix, sans l’option vide", () => {
    // quand
    const { added } = mergeDiscoveredFields(
      SCHEMA,
      [
        field("Situation familiale", {
          kind: "select",
          inputType: "select",
          options: [
            { value: "", label: "Choisir…" },
            { value: "C", label: "Célibataire" },
            { value: "M", label: "Marié(e)" },
          ],
        }),
      ],
      A,
    );

    // alors
    assert.equal(added[0].type, "choice");
    assert.deepEqual(added[0].choices, [
      { value: "C", label: "Célibataire" },
      { value: "M", label: "Marié(e)" },
    ]);
  });

  it("doit ne créer qu’une question pour deux libellés de même sens dans le même signalement", () => {
    // quand
    const { added } = mergeDiscoveredFields(
      SCHEMA,
      [field("Usage : loisir"), field("Usage loisir ?", { fieldKey: "text:u2" })],
      A,
    );

    // alors
    assert.equal(added.length, 1, "même sens : fusionnés dans le même signalement");
  });

  it("doit donner des chemins distincts à deux questions différentes dont le libellé donne le même code", () => {
    // étant donné
    const list = field("Stationnement", {
      fieldKey: "select:stationnement",
      kind: "select",
      inputType: "select",
      options: [
        { value: "G", label: "Garage" },
        { value: "R", label: "Rue" },
      ],
      needsChoice: true, // l'extranet refuse la réponse en texte : sa liste reste une question à part
    });

    // quand
    const { added, mapping } = mergeDiscoveredFields(SCHEMA, [field("Stationnement"), list], A);

    // alors
    assert.deepEqual(
      added.map(question => question.canonicalPath),
      ["extra.stationnement", "extra.stationnement_2"],
    );
    assert.equal(mapping["text:stationnement"], "extra.stationnement");
    assert.equal(mapping["select:stationnement"], "extra.stationnement_2");
    assert.ok(added.every(question => isCanonicalPath(question.canonicalPath)));
  });
});

describe("Exigences des extranets", () => {
  const { applyInsurerRequirements, computeMissing } = require("../lib/shared/index.js");
  const schema = [
    {
      title: "Historique",
      questions: [
        {
          canonicalPath: "insuranceHistory.bonusMalus",
          label: "Bonus-malus",
          type: "number",
          required: false,
          withKnowledge: true,
        },
        { canonicalPath: "driver.profession", label: "Profession", type: "text", required: false },
      ],
    },
  ];

  it("doit rendre obligatoires les champs exigés, et exiger un chiffre pour une question à niveau de connaissance", () => {
    // quand
    const { schema: next, changed } = applyInsurerRequirements(schema, [
      "insuranceHistory.bonusMalus",
      "driver.profession",
    ]);

    // alors
    assert.equal(changed, true);
    assert.deepEqual(
      next[0].questions.map(q => [q.required, q.mustBeKnown]),
      [
        [true, true],
        [true, undefined],
      ],
    );

    // quand / alors
    assert.equal(applyInsurerRequirements(next, ["insuranceHistory.bonusMalus"]).changed, false, "déjà appliqué");
  });

  describe("étant donné un bonus-malus chiffré exigé par un extranet", () => {
    let next;

    beforeEach(() => {
      ({ schema: next } = applyInsurerRequirements(schema, ["insuranceHistory.bonusMalus"]));
    });

    it("doit garder la question à compléter quand « le client ne sait pas »", () => {
      // étant donné
      const unknown = { "insuranceHistory.bonusMalus": { value: null, knowledge: "DECLARED_UNKNOWN" } };

      // alors
      assert.deepEqual(computeMissing(next, unknown), ["insuranceHistory.bonusMalus"]);
    });

    it("doit tenir la question pour complète quand le chiffre est donné", () => {
      // alors
      assert.deepEqual(
        computeMissing(next, { "insuranceHistory.bonusMalus": { value: 0.85, knowledge: "KNOWN" } }),
        [],
      );
    });
  });

  it("doit créer une question obligatoire quand le champ découvert est obligatoire sur l’extranet", () => {
    // quand
    const { added } = mergeDiscoveredFields(SCHEMA, [field("Kilométrage annuel", { required: true })], A);

    // alors
    assert.equal(added[0].required, true);
  });
});

describe("schemaForCabinet", () => {
  const learned = insurerId => ({
    canonicalPath: `extra.${insurerId}`,
    label: insurerId,
    type: "text",
    required: true,
    discoveredOn: [{ insurerId, origin: "https://x", fieldKey: "k" }],
  });
  const schema = [
    ...SCHEMA,
    { title: DISCOVERED_SECTION_TITLE, discovered: true, questions: [learned("axa"), learned("maif")] },
  ];

  it("doit ne garder que les questions des assureurs activés", () => {
    // quand
    const result = schemaForCabinet(schema, ["maif"]);

    // alors
    assert.deepEqual(
      result.flatMap(s => s.questions.map(q => q.label)),
      ["Marque", "maif"],
    );
  });

  it("doit retirer la section découverte quand elle est vide", () => {
    // alors
    assert.equal(schemaForCabinet(schema, ["allianz"]).length, 1);
  });

  it("doit ne garder que les questions communes quand aucun assureur n’est choisi", () => {
    // alors
    assert.deepEqual(schemaForCabinet(schema, []), SCHEMA);
  });
});
