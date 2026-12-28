// Mémoire partagée des formulaires : clé de document, validation stricte de la structure, recouvrement des versions.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  fieldOverlap,
  looksLikePersonalData,
  memoryKey,
  sameMapping,
  validateMemoryInput,
} = require("../lib/core/form-memory.utils.js");

const field = (overrides = {}) => ({
  fieldKey: "text:nom",
  label: "Nom",
  type: "text",
  order: 0,
  canonicalPath: "client.lastName",
  confidence: 0.9,
  ...overrides,
});
const input = (overrides = {}) => ({
  origin: "https://extranet.assureur-a.fr",
  formFingerprint: "v1:0123456789abcd",
  fields: [field()],
  ...overrides,
});
const rejects = (data, pattern) =>
  assert.throws(
    () => validateMemoryInput(data),
    error => pattern.test(error.message),
  );

describe("memoryKey", () => {
  it("doit être le sha256 hexadécimal tronqué à 32 caractères de « origine|empreinte » (l'extension calcule la même chose)", () => {
    // alors
    // Vecteur de référence, repris à l'identique dans les tests de l'extension.
    assert.equal(memoryKey("https://extranet.assureur-a.fr", "v1:0123456789abcd"), "2fe4dee1e2591c20e03a9bc47a9abe63");
  });

  describe("étant donné la clé d'une origine et d'une empreinte", () => {
    const base = memoryKey("https://a.fr", "v1:0123456789abcd");

    it("doit changer avec l'origine", () => {
      // alors
      assert.notEqual(base, memoryKey("https://b.fr", "v1:0123456789abcd"));
    });

    it("doit changer avec l'empreinte", () => {
      // alors
      assert.notEqual(base, memoryKey("https://a.fr", "v1:0123456789abce"));
    });

    it("doit rester la même quand ni l'une ni l'autre ne change", () => {
      // alors
      assert.equal(base, memoryKey("https://a.fr", "v1:0123456789abcd"));
    });
  });
});

describe("validateMemoryInput : seule de la structure est acceptée", () => {
  it("doit accepter une mémoire valide, avec un champ sans équivalent (chemin null)", () => {
    // quand
    const result = validateMemoryInput(
      input({
        fields: [
          field(),
          field({
            fieldKey: "radio:civilite",
            type: "radio",
            label: "Civilité",
            order: 1,
            canonicalPath: null,
            confidence: 0,
          }),
        ],
      }),
    );

    // alors
    assert.equal(result.fields.length, 2);
    assert.equal(result.fields[1].canonicalPath, null);
  });

  it("doit arrondir la confiance à deux décimales", () => {
    // alors
    assert.equal(validateMemoryInput(input({ fields: [field({ confidence: 0.87654 })] })).fields[0].confidence, 0.88);
  });

  it("doit garder les champs dans l'ordre reçu, avec leur numéro d'ordre", () => {
    // quand
    const { fields } = validateMemoryInput(
      input({
        fields: [
          field({ fieldKey: "text:prenom", canonicalPath: "client.firstName", order: 5 }),
          field({ fieldKey: "text:nom", order: 2 }),
          field({ fieldKey: "text:adresse", canonicalPath: null, order: 9 }),
        ],
      }),
    );

    // alors
    assert.deepEqual(
      fields.map(f => [f.fieldKey, f.order]),
      [
        ["text:prenom", 5],
        ["text:nom", 2],
        ["text:adresse", 9],
      ],
    );
  });

  it("doit refuser une origine invalide (http, chemin, schéma inconnu)", () => {
    // alors
    for (const origin of [
      "http://extranet.assureur-a.fr",
      "https://extranet.assureur-a.fr/devis",
      "javascript:alert(1)",
      "extranet.assureur-a.fr",
      "",
      42,
    ]) {
      rejects(input({ origin }), /Origine/);
    }
  });

  it("doit accepter une origine http sur localhost", () => {
    // alors
    assert.doesNotThrow(() => validateMemoryInput(input({ origin: "http://localhost:8080" })));
  });

  it("doit refuser une empreinte invalide", () => {
    // alors
    for (const formFingerprint of ["", "v1:xyz", "0123456789abcd", "v1:0123456789ABCD"])
      rejects(input({ formFingerprint }), /Empreinte/);
  });

  it("doit refuser une liste de champs vide, trop longue ou qui n'est pas une liste", () => {
    // alors
    rejects(input({ fields: [] }), /champs attendus/);
    rejects(input({ fields: "x" }), /champs attendus/);
    rejects(
      input({ fields: Array.from({ length: 301 }, (_, i) => field({ fieldKey: `text:f${i}` })) }),
      /champs attendus/,
    );
  });

  it("doit refuser un chemin hors du modèle canonique", () => {
    // alors
    rejects(input({ fields: [field({ canonicalPath: "client.shoeSize" })] }), /hors du modèle canonique/);
    rejects(input({ fields: [field({ canonicalPath: "__proto__" })] }), /hors du modèle canonique/);
    rejects(input({ fields: [field({ canonicalPath: 42 })] }), /hors du modèle canonique/);
  });

  it("doit refuser toute propriété en plus : une valeur ne peut pas se glisser dans la mémoire", () => {
    // alors
    rejects(input({ fields: [field({ value: "Dupont" })] }), /propriété inattendue \(value\)/);
    rejects(input({ fields: [field({ valeur: "Dupont", client: "x" })] }), /propriété inattendue/);
  });

  it("doit refuser un libellé trop long ou qui ressemble à une donnée personnelle", () => {
    // alors
    for (const label of [
      "jean.dupont@example.fr",
      "06 12 34 56 78",
      "0612345678",
      "FR7630006000011234567890189",
      "x".repeat(121),
    ]) {
      rejects(input({ fields: [field({ label })] }), /libellé invalide/);
    }
  });

  it("doit accepter un libellé de formulaire ordinaire ou absent", () => {
    // alors
    assert.doesNotThrow(() =>
      validateMemoryInput(input({ fields: [field({ label: "Date de première mise en circulation (JJ/MM/AAAA)" })] })),
    );
    assert.doesNotThrow(() => validateMemoryInput(input({ fields: [field({ label: null })] })));
  });

  it("doit refuser une clé de champ qui n'est pas de la structure", () => {
    // alors
    for (const fieldKey of [
      "Nom",
      "text:",
      "text:Dupont Jean",
      "text:" + "a".repeat(101),
      "text:a@b.fr",
      "autre:nom",
    ]) {
      rejects(input({ fields: [field({ fieldKey })] }), /clé invalide|type invalide/);
    }
  });

  it("doit refuser une clé de champ en double", () => {
    // alors
    rejects(input({ fields: [field(), field()] }), /en double/);
  });

  it("doit accepter deux champs de même nom quand leurs clés sont numérotées", () => {
    // alors
    assert.doesNotThrow(() =>
      validateMemoryInput(
        input({ fields: [field({ fieldKey: "text:nom" }), field({ fieldKey: "text:nom#2", order: 1 })] }),
      ),
    );
  });

  it("doit refuser un type inconnu ou différent de celui de la clé", () => {
    // alors
    rejects(input({ fields: [field({ type: "iframe", fieldKey: "iframe:nom" })] }), /type invalide/);
    rejects(input({ fields: [field({ type: "select" })] }), /type invalide/);
  });

  it("doit refuser un ordre négatif ou décimal", () => {
    // alors
    rejects(input({ fields: [field({ order: -1 })] }), /ordre invalide/);
    rejects(input({ fields: [field({ order: 1.5 })] }), /ordre invalide/);
  });

  it("doit refuser une confiance absente, non numérique ou hors de 0 à 1", () => {
    // alors
    for (const confidence of [-0.1, 1.1, "0.9", NaN, undefined])
      rejects(input({ fields: [field({ confidence })] }), /confiance invalide/);
  });

  it("doit refuser un corps qui n'est pas un objet", () => {
    // alors
    for (const data of [null, undefined, "x", 42, []]) rejects(data, /Origine/);
  });
});

describe("looksLikePersonalData", () => {
  it("doit repérer un e-mail, un numéro de téléphone, une date et un code postal saisis", () => {
    // alors
    assert.equal(looksLikePersonalData("a@b.fr"), true);
    assert.equal(looksLikePersonalData("06.12.34.56.78"), true);
    assert.equal(looksLikePersonalData("12/03/1985 75002 Paris"), true); // une date et un code postal saisis ne sont pas un libellé
  });

  it("doit ne pas repérer les libellés de formulaire", () => {
    // alors
    assert.equal(looksLikePersonalData("Code postal"), false);
    assert.equal(looksLikePersonalData("Puissance fiscale (CV)"), false);
  });
});

describe("sameMapping / fieldOverlap", () => {
  describe("étant donné les associations d'un formulaire", () => {
    const a = [field(), field({ fieldKey: "text:prenom", canonicalPath: "client.firstName" })];

    it("doit les reconnaître identiques sans tenir compte de l'ordre ni de la confiance", () => {
      // étant donné
      const b = [
        field({ fieldKey: "text:prenom", canonicalPath: "client.firstName", confidence: 0.5 }),
        field({ confidence: 0.99 }),
      ];

      // alors
      assert.equal(sameMapping(a, b), true);
    });

    it("doit les reconnaître différentes quand un champ change de chemin", () => {
      // alors
      assert.equal(sameMapping(a, [field({ canonicalPath: "client.firstName" }), a[1]]), false);
    });
  });

  it("doit mesurer combien de champs de l'ancien formulaire se retrouvent dans le nouveau", () => {
    // étant donné
    const old = ["a", "b", "c", "d"].map(k => ({ fieldKey: `text:${k}` }));

    // alors
    assert.equal(
      fieldOverlap(
        old,
        ["a", "b", "c", "x"].map(k => ({ fieldKey: `text:${k}` })),
      ),
      0.75,
    );
    assert.equal(fieldOverlap(old, [{ fieldKey: "text:z" }]), 0);
    assert.equal(fieldOverlap([], old), 0);
  });
});

describe("originHost / hostMatches : origines acceptées", () => {
  const { hostMatches, originHost } = require("../lib/core/origin.utils.js");

  it("doit refuser localhost hors des emulators", () => {
    // alors
    assert.equal(originHost("http://localhost:5000", false), null);
  });

  it("doit accepter localhost dans les emulators", () => {
    // alors
    assert.equal(originHost("http://localhost:5000", true), "localhost");
  });

  it("doit refuser http ailleurs que sur localhost, même dans les emulators", () => {
    // alors
    assert.equal(originHost("http://extranet.axa.fr", true), null);
  });

  it("doit rendre l'hôte d'une origine https", () => {
    // alors
    assert.equal(originHost("https://extranet.axa.fr", false), "extranet.axa.fr");
  });

  it("doit renvoyer null quand le texte n'est pas une URL", () => {
    // alors
    assert.equal(originHost("pas une url", true), null);
  });

  it("doit accepter le domaine exact ou un sous-domaine", () => {
    // alors
    assert.ok(hostMatches("extranet.axa.fr", ["axa.fr"]));
    assert.ok(hostMatches("axa.fr", ["axa.fr"]));
  });

  it("doit refuser un domaine qui finit pareil, ou tout domaine quand la liste est vide", () => {
    // alors
    assert.ok(!hostMatches("faux-axa.fr", ["axa.fr"]));
    assert.ok(!hostMatches("axa.fr", []));
  });
});

describe("isInsurerExtranetOrigin : signalement de champs", () => {
  const { isInsurerExtranetOrigin } = require("../lib/core/origin.utils.js");

  it("doit accepter un sous-domaine https de l’assureur", () => {
    // alors
    assert.ok(isInsurerExtranetOrigin("https://extranet.axa.fr", ["axa.fr"], false));
  });

  it("doit refuser un domaine qui finit seulement comme celui de l’assureur", () => {
    // alors
    assert.ok(!isInsurerExtranetOrigin("https://faux-axa.fr", ["axa.fr"], false));
  });

  it("doit toujours refuser localhost hors des emulators (questionnaire commun protégé)", () => {
    // alors
    assert.ok(!isInsurerExtranetOrigin("http://localhost:8090", ["localhost:8090"], false));
    assert.ok(!isInsurerExtranetOrigin("http://localhost", ["localhost"], false));
  });

  it("doit accepter localhost dans les emulators", () => {
    // alors
    assert.ok(isInsurerExtranetOrigin("http://localhost:8090", [], true));
  });
});

describe("mémoire commune : jamais de chemin vide", () => {
  const { sharedFields } = require("../lib/memoires/memoires.callable.js");

  it("doit écarter les champs non associés", () => {
    // étant donné
    const fields = [
      { fieldKey: "text:nom", label: "Nom", type: "text", order: 0, canonicalPath: "client.lastName", confidence: 0.9 },
      { fieldKey: "text:x", label: "X", type: "text", order: 1, canonicalPath: null, confidence: 0.1 },
    ];

    // alors
    assert.deepEqual(
      sharedFields(fields).map(f => f.fieldKey),
      ["text:nom"],
    );
  });
});
