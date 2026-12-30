// Chat (D-08, D-11) : contrôle de ce que l'IA renvoie. Liste fermée, rien d'inventé, réponses impossibles refusées.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  buildSystemPrompt,
  decide,
  openDocument,
  isSupported,
  nextRequest,
  OUT_OF_SCOPE_TEXT,
  NOT_UNDERSTOOD_TEXT,
  toContents,
} = require("../lib/chat/chat.logic.js");
const { CHAT_ACTION_TYPES, CHAT_ACTIONS, chatExpiresAt } = require("../lib/shared/index.js");

const SCHEMA = [
  {
    title: "Conducteur",
    questions: [
      { canonicalPath: "driver.lastName", label: "Nom", type: "text", required: true },
      { canonicalPath: "driver.birthDate", label: "Date de naissance", type: "date", required: true },
      {
        canonicalPath: "vehicle.usage",
        label: "Usage",
        type: "choice",
        required: true,
        choices: [
          { value: "prive", label: "Privé" },
          { value: "professionnel", label: "Professionnel" },
        ],
      },
      { canonicalPath: "vehicle.fiscalPower", label: "Puissance fiscale", type: "number", required: false },
      {
        canonicalPath: "insuranceHistory.bonusMalus",
        label: "Bonus-malus",
        type: "number",
        required: false,
        withKnowledge: true,
      },
    ],
  },
];
const COMPLETE = { "driver.lastName": "Petit", "driver.birthDate": "1985-03-12", "vehicle.usage": "prive" };

const dossier = overrides => ({
  id: "d1",
  status: "brouillon",
  schema: SCHEMA,
  data: {},
  guarantees: [
    { code: "RC", label: "Responsabilité civile" },
    { code: "BDG", label: "Bris de glace" },
  ],
  need: null,
  needValidated: false,
  insurerIds: ["oyat"],
  ...overrides,
});
const state = overrides => ({
  products: [{ id: "auto", name: "Auto" }],
  assureId: null,
  productId: null,
  dossier: null,
  ...overrides,
});
const withDossier = overrides => state({ assureId: "a1", productId: "auto", dossier: dossier(overrides) });

/** Ce que le chat décide quand le courtier écrit [text] et que l'IA répond [reply]. */
const answerTo = (text, reply, current = state()) =>
  decide(typeof reply === "string" ? reply : JSON.stringify(reply), current, [{ role: "courtier", text }]);
const save = (text, reponses, current = withDossier()) =>
  answerTo(text, { type: "enregistrer_reponses", reponses }, current);

describe("Actions proposées par le chat", () => {
  it("doit chercher d'abord le client quand le courtier le nomme, et retenir le produit et le nom", () => {
    // quand
    const decision = answerTo("assurance auto pour Hugo Petit", {
      type: "chercher_client",
      recherche: "Hugo Petit",
      produit: "auto",
      client: { firstName: { value: "Hugo", quote: "Hugo Petit" }, lastName: { value: "Petit", quote: "Hugo Petit" } },
    });

    // alors
    assert.deepEqual(decision.action, { type: "chercher_client", query: "Hugo Petit" });
    assert.equal(decision.productId, "auto");
    assert.equal(decision.pendingClient.lastName, "Petit");
  });

  it("doit exiger une confirmation pour toute action qui écrit", () => {
    // alors
    const free = CHAT_ACTION_TYPES.filter(type => !CHAT_ACTIONS[type].confirm);
    assert.deepEqual(free, ["chercher_client", "lire_document"]);
  });

  it("doit répondre qu'il ne peut pas aider quand l'action n'est pas dans la liste", () => {
    for (const type of ["hors_sujet", "supprimer_dossier", "constructor", undefined]) {
      // quand
      const decision = answerTo("quel temps fait-il ?", { type, message: "Il fait beau" });

      // alors
      assert.equal(decision.text, OUT_OF_SCOPE_TEXT);
      assert.equal(decision.action, null);
    }
  });

  it("doit demander de reformuler quand la réponse de l'IA est illisible", () => {
    // alors
    assert.equal(answerTo("bonjour", "désolé").text, NOT_UNDERSTOOD_TEXT);
    assert.equal(answerTo("bonjour", { type: "question", message: "  " }).text, NOT_UNDERSTOOD_TEXT);
  });

  it("doit prendre le client du dossier dans la conversation, jamais dans la réponse de l'IA", () => {
    // quand
    const decision = answerTo(
      "crée le dossier auto",
      { type: "creer_dossier", produit: "auto", assureId: "autre" },
      state({ assureId: "a1" }),
    );

    // alors
    assert.deepEqual(decision.action, { type: "creer_dossier", assureId: "a1", productId: "auto" });
  });

  it("doit demander le client, le produit ou le dossier qui manque", () => {
    // alors
    const noClient = answerTo("crée le dossier", { type: "creer_dossier" });
    assert.equal(noClient.action, null);
    assert.match(noClient.text, /quel client/);
    const noProduct = answerTo("moto", { type: "creer_dossier", produit: "moto" }, state({ assureId: "a1" }));
    assert.equal(noProduct.action, null);
    assert.match(noProduct.text, /quel produit : Auto/);
    const noDossier = answerTo("lis la carte grise", { type: "lire_document", document: "carte_grise" });
    assert.equal(noDossier.action, null);
    assert.match(noDossier.text, /d'abord un dossier/);
  });

  it("doit ouvrir la lecture d'un document joint, seulement pour un dossier encore modifiable", () => {
    // alors
    assert.deepEqual(openDocument(withDossier()).action, {
      type: "lire_document",
      dossierId: "d1",
      documentType: null,
    });
    assert.equal(openDocument(state()).action, null);
    assert.equal(openDocument(withDossier({ status: "souscrit" })).action, null);
  });

  it("doit ne lancer la tarification qu'une fois la couverture validée, chez les extranets cochés", () => {
    // étant donné
    const launch = overrides => answerTo("lance", { type: "lancer_tarification" }, withDossier(overrides));

    // alors
    assert.equal(launch({}).action, null);
    assert.equal(launch({ status: "besoin_valide", needValidated: true, insurerIds: [] }).action, null);
    assert.deepEqual(launch({ status: "besoin_valide", needValidated: true }).action, {
      type: "lancer_tarification",
      dossierId: "d1",
      insurerIds: ["oyat"],
    });
  });

  it("doit ne rien modifier d'un dossier terminé", () => {
    // quand
    const decision = save(
      "nom Petit",
      [{ path: "driver.lastName", value: "Petit", quote: "Petit" }],
      withDossier({ status: "souscrit" }),
    );

    // alors
    assert.equal(decision.action, null);
    assert.match(decision.text, /plus modifiable/);
  });
});

describe("Rien d'inventé", () => {
  it("doit garder les réponses que le courtier a écrites, aux accents et à la casse près", () => {
    // quand
    const decision = save("M. PÉTIT, né le 12/03/1985, usage privé, 5 CV", [
      { path: "driver.lastName", value: "Petit", quote: "M. Petit" },
      { path: "driver.birthDate", value: "1985-03-12", quote: "né le 12/03/1985" },
      { path: "vehicle.usage", value: "prive", quote: "usage privé" },
      { path: "vehicle.fiscalPower", value: 5, quote: "5 CV" },
    ]);

    // alors
    assert.deepEqual(
      decision.action.answers.map(({ path, value }) => [path, value]),
      [
        ["driver.lastName", "Petit"],
        ["driver.birthDate", "1985-03-12"],
        ["vehicle.usage", "prive"],
        ["vehicle.fiscalPower", 5],
      ],
    );
  });

  it("doit écarter puis demander une réponse sans extrait des messages du courtier", () => {
    // quand
    const decision = save("il s'appelle Petit", [
      { path: "driver.lastName", value: "Petit", quote: "Petit" },
      { path: "driver.birthDate", value: "1985-03-12", quote: "né le 12/03/1985" },
      { path: "vehicle.usage", value: "prive" },
    ]);

    // alors
    assert.deepEqual(
      decision.action.answers.map(a => a.path),
      ["driver.lastName"],
    );
    assert.match(decision.text, /préciser : Date de naissance, Usage/);
  });

  it("doit ne pas prendre un extrait dans un message du chat", () => {
    // quand
    const decision = decide(
      JSON.stringify({
        type: "enregistrer_reponses",
        reponses: [{ path: "driver.lastName", value: "Martin", quote: "Martin" }],
      }),
      withDossier(),
      [
        { role: "assistant", text: "Est-ce Martin ?" },
        { role: "courtier", text: "je ne sais plus" },
      ],
    );

    // alors
    assert.equal(decision.action, null);
    assert.match(decision.text, /préciser : Nom/);
  });

  it("doit refuser une valeur différente de celle de l'extrait", () => {
    // alors
    assert.equal(isSupported("number", 6, "5 CV"), false);
    assert.equal(isSupported("number", 12000, "12 000 km"), true);
    assert.equal(isSupported("number", 0.85, "bonus 0,85"), true);
    assert.equal(isSupported("number", 0, "aucun sinistre"), true);
    assert.equal(isSupported("number", 2, "deux sinistres"), true);
    assert.equal(isSupported("number", 1, "jeune conducteur"), false);
    assert.equal(isSupported("date", "1985-12-03", "12/03/1985"), false);
    assert.equal(isSupported("date", "1985-03-12", "le 12 mars 85"), true);
    assert.equal(isSupported("date", "1985-04-12", "le 12 mars 1985"), false);
    assert.equal(isSupported("date", "2019-05-01", "en mai 2019"), false);
    assert.equal(isSupported("text", "AB-123-CD", "plaque AB123CD"), true);
  });

  it("doit garder « le client ne sait pas », seulement si le courtier l'a dit", () => {
    // étant donné
    const answer = quote => [{ path: "insuranceHistory.bonusMalus", value: "inconnu", quote }];

    // alors
    assert.deepEqual(save("il ne sait pas son bonus", answer("il ne sait pas")).action.answers[0].value, {
      value: null,
      knowledge: "DECLARED_UNKNOWN",
    });
    assert.equal(save("son bonus", answer("son bonus")).action, null);
  });

  it("doit ne proposer un client qu'avec les champs donnés, les autres vides", () => {
    // quand
    const { action } = answerTo("nouveau client Hugo Petit", {
      type: "creer_client",
      client: {
        firstName: { value: "Hugo", quote: "Hugo Petit" },
        lastName: { value: "Petit", quote: "Hugo Petit" },
        civilite: { value: "M." },
        email: { value: "hugo@petit.fr", quote: "hugo@petit.fr" },
      },
    });

    // alors
    assert.deepEqual(action.client, {
      type: "particulier",
      civilite: null,
      firstName: "Hugo",
      lastName: "Petit",
      companyName: null,
      siret: null,
      birthDate: null,
      email: null,
      phone: null,
      address: { street: null, postalCode: null, city: null },
    });
  });

  it("doit demander le nom du client plutôt que de chercher autre chose", () => {
    // quand
    const decision = answerTo("une assurance auto", { type: "chercher_client", recherche: "Dupont" });

    // alors
    assert.equal(decision.action, null);
    assert.match(decision.text, /quel client/);
  });
});

describe("Réponses impossibles", () => {
  it("doit refuser et redemander une date qui n'existe pas ou un choix inconnu", () => {
    // quand
    const decision = save("Petit, né le 31/02/1985, usage spatial", [
      { path: "driver.lastName", value: "Petit", quote: "Petit" },
      { path: "driver.birthDate", value: "1985-02-31", quote: "né le 31/02/1985" },
      { path: "vehicle.usage", value: "spatial", quote: "usage spatial" },
    ]);

    // alors
    assert.deepEqual(
      decision.action.answers.map(a => a.path),
      ["driver.lastName"],
    );
    assert.match(decision.text, /Je ne peux pas accepter : .*Date de naissance.*Usage.*redonner/s);
  });

  it("doit refuser et redemander un champ impossible de la fiche client", () => {
    // quand
    const { action, text } = answerTo("Petit, code postal 750", {
      type: "creer_client",
      client: { lastName: { value: "Petit", quote: "Petit" }, postalCode: { value: "750", quote: "code postal 750" } },
    });

    // alors
    assert.equal(action.client.address.postalCode, null);
    assert.match(text, /« Code postal » : 5 chiffres attendus/);
  });

  it("doit ignorer une question qui n'est pas dans le questionnaire du produit", () => {
    // quand
    const decision = save("Petit, Paris", [{ path: "vehicle.brand", value: "Paris", quote: "Paris" }]);

    // alors
    assert.equal(decision.action, null);
  });
});

describe("Couverture souhaitée", () => {
  const validate = (text, besoin, overrides) =>
    answerTo(text, { type: "valider_besoin", besoin }, withDossier({ data: COMPLETE, ...overrides }));
  const besoin = {
    coverageLevel: { value: "tous_risques", quote: "tous risques" },
    budgetMax: { value: 650, quote: "650 €" },
    garanties: [
      { code: "RC", obligatoire: true, quote: "responsabilité civile" },
      { code: "BDG", obligatoire: false, quote: "bris de glace si possible" },
    ],
  };
  const TEXT = "tous risques, 650 € maximum, responsabilité civile et bris de glace si possible";

  it("doit proposer la couverture dictée par le courtier", () => {
    // alors
    assert.deepEqual(validate(TEXT, besoin).action, {
      type: "valider_besoin",
      dossierId: "d1",
      need: {
        coverageLevel: "tous_risques",
        budgetMax: 650,
        maxDeductible: null,
        mandatoryGuarantees: ["RC"],
        niceToHave: ["BDG"],
        notes: null,
      },
    });
  });

  it("doit demander ce qui manque avant de valider", () => {
    // alors
    const incomplete = validate(TEXT, besoin, { data: {} });
    assert.equal(incomplete.action, null);
    assert.match(incomplete.text, /Il me faut encore, pour « Conducteur »/);
    const noGuarantee = validate("tous risques", { coverageLevel: besoin.coverageLevel });
    assert.equal(noGuarantee.action, null);
    assert.match(noGuarantee.text, /au moins une garantie/);
  });

  it("doit refuser une garantie qui n'existe pas", () => {
    // quand
    const decision = validate(TEXT, { ...besoin, garanties: [{ code: "LUNE", quote: "bris de glace" }] });

    // alors
    assert.equal(decision.action, null);
    assert.match(decision.text, /Garantie inconnue/);
  });
});

describe("Suite de la conversation", () => {
  it("doit demander les questions de la première section incomplète, puis la couverture", () => {
    // alors
    assert.match(nextRequest(dossier()), /« Conducteur » : Nom, Date de naissance, Usage/);
    assert.match(nextRequest(dossier({ data: COMPLETE })), /Quelle couverture/);
  });

  it("doit ne pas envoyer à l'IA les valeurs déjà enregistrées dans le dossier", () => {
    // quand
    const prompt = buildSystemPrompt(withDossier({ data: { "driver.lastName": "Zacharie" } }));

    // alors
    assert.match(prompt, /driver\.lastName \(Nom\) : texte \[répondu\]/);
    assert.match(prompt, /driver\.birthDate .*\[manquant\]/);
    assert.doesNotMatch(prompt, /Zacharie/);
  });

  it("doit commencer l'historique par le courtier et réunir les messages voisins", () => {
    // quand
    const contents = toContents([
      { role: "assistant", text: "a" },
      { role: "courtier", text: "b" },
      { role: "courtier", text: "c" },
      { role: "assistant", text: "d" },
    ]);

    // alors
    assert.deepEqual(contents, [
      { role: "user", parts: [{ text: "b" }, { text: "c" }] },
      { role: "model", parts: [{ text: "d" }] },
    ]);
  });
});

describe("Durée de conservation", () => {
  it("doit garder une conversation 3 mois après son dernier message", () => {
    // alors
    assert.equal(chatExpiresAt(new Date("2026-12-30T10:00:00Z")).toISOString(), "2027-03-30T10:00:00.000Z");
    assert.equal(chatExpiresAt(new Date("2026-11-30T10:00:00Z")).toISOString(), "2027-02-28T10:00:00.000Z");
  });
});
