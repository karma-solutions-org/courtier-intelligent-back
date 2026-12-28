// Proposition (Epic E14) : email de proposition (échappement), relances, validation de la souscription.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildProposalEmail, formatEuros } = require("../lib/propositions/proposition.utils.js");
const { validateContractNumber, validateEffectiveDate } = require("../lib/shared/index.js");

const NOW = Date.UTC(2026, 9, 9, 7);

const input = {
  cabinet: {
    name: "Cabinet <Dupont> & Fils",
    orias: "12345678",
    address: '1 rue "A"',
    phone: "01 02",
    email: "c@x.fr",
  },
  assureName: "<script>alert(1)</script>",
  insurerName: "Assur'Plus",
  reference: "2026-000001",
  premiumAnnual: 1234.5,
  premiumMonthly: 103,
  deductibles: { general: 300 },
  guarantees: [
    { code: "BDG", label: "Bris <de> glace", included: true, limit: 1500, deductible: null },
    { code: "VOL", label: "Vol absent", included: false, limit: null, deductible: null },
  ],
  justification: "Meilleur prix\n<b>et</b> garanties",
  message: "Bonjour & merci",
};

describe("buildProposalEmail", () => {
  it("doit échapper toutes les valeurs saisies", () => {
    // quand
    const { html, subject } = buildProposalEmail(input);

    // alors
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes("Cabinet &lt;Dupont&gt; &amp; Fils"));
    assert.ok(html.includes("Assur&#39;Plus"));
    assert.ok(html.includes("1 rue &quot;A&quot;"));
    assert.ok(html.includes("Bris &lt;de&gt; glace"));
    assert.ok(html.includes("&lt;b&gt;et&lt;/b&gt;"));
    assert.ok(html.includes("Bonjour &amp; merci"));
    assert.ok(subject.includes("Cabinet <Dupont>"), "le sujet est du texte brut");
  });

  it("doit contenir tarif, franchises, garanties incluses, justification et mentions ORIAS", () => {
    // quand
    const { html } = buildProposalEmail(input);

    // alors
    assert.ok(html.includes(formatEuros(1234.5)));
    assert.ok(html.includes("Franchise générale"));
    assert.ok(!html.includes("Vol absent"), "garantie non incluse absente");
    assert.ok(html.includes("Meilleur prix<br>"));
    assert.ok(html.includes("ORIAS sous le n° 12345678"));
  });

  it("doit formater les montants en euros", () => {
    // alors
    assert.equal(formatEuros(1234.5), "1 234,50 €");
    assert.equal(formatEuros(300), "300 €");
  });
});

describe("buildProposalEmail : exclusions et écarts avec le besoin", () => {
  it("doit lister les exclusions et les écarts, échappés", () => {
    // quand
    const { html } = buildProposalEmail({
      ...input,
      exclusions: ["Conduite <alcool>"],
      gaps: [{ criterion: "mandatory_guarantee", severity: "ko", message: "Garantie Vol absente" }],
    });

    // alors
    assert.ok(html.includes("Principales exclusions") && html.includes("Conduite &lt;alcool&gt;"));
    assert.ok(html.includes("Écarts avec la couverture souhaitée") && html.includes("Garantie Vol absente"));
  });

  it("doit ne pas afficher ces rubriques quand il n'y a ni exclusion ni écart", () => {
    // quand
    const plain = buildProposalEmail(input).html;

    // alors
    assert.ok(!plain.includes("Principales exclusions") && !plain.includes("Écarts avec"));
  });
});

describe("copies figées, sans suite, doublons", () => {
  const {
    conversionOutcome,
    duplicateReasons,
    isTransitionAllowed,
    needSnapshotOf,
    offerSnapshotOf,
  } = require("../lib/shared/index.js");

  it("doit mettre des valeurs neutres dans la copie d'une offre quand elles ne sont pas renseignées", () => {
    // quand
    const snapshot = offerSnapshotOf("axa", "AXA", { premiumAnnual: 500, guarantees: [] });

    // alors
    assert.deepEqual(snapshot, {
      insurerId: "axa",
      insurerName: "AXA",
      quoteNumber: null,
      premiumAnnual: 500,
      premiumMonthly: null,
      deductibles: {},
      guarantees: [],
      exclusions: [],
      gaps: [],
      score: null,
      source: null,
    });
  });

  it("doit ne rien copier quand il n'y a pas de besoin", () => {
    // alors
    assert.equal(needSnapshotOf(null), null);
  });

  it("doit copier le besoin sans sa date de validation", () => {
    // alors
    assert.ok(!("validatedAt" in needSnapshotOf({ coverageLevel: "tiers", validatedAt: "x" })));
  });

  it("doit permettre « sans suite » depuis toute étape non finale", () => {
    // alors
    for (const from of [
      "brouillon",
      "complet",
      "besoin_valide",
      "tarification",
      "comparaison",
      "decision",
      "proposition_envoyee",
    ]) {
      assert.ok(isTransitionAllowed(from, "sans_suite"), from);
    }
  });

  it("doit refuser « sans suite » depuis une étape finale", () => {
    // alors
    for (const from of ["souscrit", "refuse", "sans_suite"]) assert.ok(!isTransitionAllowed(from, "sans_suite"), from);
  });

  it("doit compter un dossier souscrit comme gagné", () => {
    // alors
    assert.equal(conversionOutcome({ status: "souscrit" }), "won");
  });

  it("doit compter un dossier refusé comme perdu, même en corbeille", () => {
    // alors
    assert.equal(conversionOutcome({ status: "refuse", deletedAt: new Date() }), "lost");
  });

  it("doit ne compter un dossier sans suite comme perdu qu'après une proposition", () => {
    // alors
    assert.equal(conversionOutcome({ status: "sans_suite", proposal: null }), null);
    assert.equal(conversionOutcome({ status: "sans_suite", proposal: { sentTo: "a@b.fr" } }), "lost");
  });

  it("doit ne pas compter un dossier encore en cours", () => {
    // alors
    assert.equal(conversionOutcome({ status: "decision" }), null);
  });

  it("doit signaler un doublon quand le SIRET est le même, espaces compris", () => {
    // alors
    assert.deepEqual(duplicateReasons({ siret: "123 456 789 00012" }, { siret: "12345678900012" }), ["siret"]);
  });

  it("doit signaler un doublon quand l'email est le même, à la casse près", () => {
    // alors
    assert.deepEqual(duplicateReasons({ email: "A@B.fr" }, { email: "a@b.fr" }), ["email"]);
  });

  it("doit signaler un doublon quand le nom et la naissance sont les mêmes, aux accents et à la casse près", () => {
    // alors
    assert.deepEqual(
      duplicateReasons(
        { firstName: "Élodie", lastName: "Durand", birthDate: "1990-01-01" },
        { firstName: "elodie", lastName: "DURAND", birthDate: "1990-01-01" },
      ),
      ["nom_naissance"],
    );
  });

  it("doit ne pas signaler de doublon sur le nom seul, sans date de naissance", () => {
    // alors
    assert.deepEqual(
      duplicateReasons({ firstName: "Jean", lastName: "Durand" }, { firstName: "Jean", lastName: "Durand" }),
      [],
    );
  });

  it("doit signaler un doublon quand la raison sociale est la même, aux espaces et à la casse près", () => {
    // alors
    assert.deepEqual(duplicateReasons({ companyName: "ACME  SAS" }, { companyName: "acme sas" }), ["raison_sociale"]);
  });
});

describe("validation de la souscription", () => {
  const today = new Date(NOW);

  it("doit accepter un numéro de contrat", () => {
    // alors
    assert.equal(validateContractNumber("C-123"), null);
  });

  it("doit refuser un numéro de contrat vide ou de plus de 50 caractères", () => {
    // alors
    assert.ok(validateContractNumber("  "));
    assert.ok(validateContractNumber("x".repeat(51)));
  });

  it("doit accepter une date d'effet proche", () => {
    // alors
    assert.equal(validateEffectiveDate("2026-11-01", today), null);
  });

  it("doit refuser une date d'effet inexistante, mal écrite, trop lointaine ou trop ancienne", () => {
    // alors
    assert.ok(validateEffectiveDate("2026-02-30", today));
    assert.ok(validateEffectiveDate("01/11/2026", today));
    assert.ok(validateEffectiveDate("2030-01-01", today));
    assert.ok(validateEffectiveDate("2024-01-01", today));
  });
});
