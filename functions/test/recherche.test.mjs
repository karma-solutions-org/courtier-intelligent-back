// Recherche Elasticsearch : documents indexés et requêtes (fonctions pures, sans cluster).
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  ASSURE_SEARCH_FIELDS,
  assureDisplayName,
  buildSearchQuery,
  cleanSearchInput,
  dossierTerms,
  DOSSIER_SEARCH_FIELDS,
  periodOf,
  sortOf,
  pageOf,
  toAssureSearchDoc,
  toDossierSearchDoc,
} = require("../lib/elastic/search.documents.js");
const { indexPrefix } = require("../lib/elastic/elastic.util.js");

describe("Documents indexés", () => {
  it("doit indexer un client avec son cabinet, ses champs cherchés et l'état corbeille", () => {
    // quand
    const doc = toAssureSearchDoc("cab1", "a1", {
      type: "particulier",
      firstName: " Corinne ",
      lastName: "Berthier",
      email: "c@b.fr",
      address: { city: "Lyon", postalCode: "69001" },
      deletedAt: { seconds: 1 },
      createdBy: "u1",
    });

    // alors
    assert.deepEqual(doc, {
      id: "a1",
      cabinetId: "cab1",
      type: "particulier",
      lastName: "Berthier",
      firstName: "Corinne",
      companyName: null,
      email: "c@b.fr",
      phone: null,
      siret: null,
      city: "Lyon",
      postalCode: "69001",
      createdAt: null,
      deleted: true,
      deletedAt: 1000,
    });
  });

  it("doit indexer un dossier avec le nom de son client", () => {
    // quand
    const doc = toDossierSearchDoc(
      "cab1",
      "d1",
      { assureId: "a1", reference: "2026-000001", status: "brouillon" },
      "Corinne Berthier",
    );

    // alors
    assert.equal(doc.assureName, "Corinne Berthier");
    assert.equal(doc.cabinetId, "cab1");
    assert.equal(doc.deleted, false);
  });

  it("doit afficher la raison sociale, sinon le prénom et le nom", () => {
    // alors
    assert.equal(assureDisplayName({ companyName: "ACME", firstName: "A", lastName: "B" }), "ACME");
    assert.equal(assureDisplayName({ firstName: "Corinne", lastName: "Berthier" }), "Corinne Berthier");
  });

  it("doit n'afficher aucun nom quand le client est introuvable", () => {
    // alors
    assert.equal(assureDisplayName(undefined), null);
  });
});

describe("Requête de recherche", () => {
  it("doit toujours filtrer sur le cabinet et la corbeille", () => {
    // quand
    const query = buildSearchQuery("cab1", "berthier", ASSURE_SEARCH_FIELDS, { deleted: false });

    // alors
    assert.deepEqual(query.bool.filter, [{ term: { "cabinetId.keyword": "cab1" } }, { term: { deleted: false } }]);
    assert.equal(query.bool.minimum_should_match, 1);
    assert.equal(query.bool.should.length, 3);
  });

  it("doit renvoyer tout le cabinet, sans clause de correspondance, quand il n'y a pas de texte", () => {
    // quand
    const query = buildSearchQuery("cab1", "", ASSURE_SEARCH_FIELDS, { deleted: true });

    // alors
    assert.deepEqual(query, {
      bool: { filter: [{ term: { "cabinetId.keyword": "cab1" } }, { term: { deleted: true } }] },
    });
  });

  it("doit neutraliser les caractères spéciaux de la syntaxe de recherche", () => {
    // quand
    const query = buildSearchQuery("cab1", 'ber*th"ier OR (x)', ASSURE_SEARCH_FIELDS, { deleted: false });

    // alors
    const wildcard = query.bool.should[2].query_string.query;
    assert.equal(wildcard, "*ber* AND *th* AND *ier* AND *or* AND *x*");
    assert.deepEqual(
      query.bool.should[2].query_string.fields,
      ASSURE_SEARCH_FIELDS.map(f => f.split("^")[0]),
    );
  });

  it("doit nettoyer la saisie et la borner à 100 caractères", () => {
    // alors
    assert.equal(cleanSearchInput("  a   b  "), "a b");
    assert.equal(cleanSearchInput(42), "");
    assert.equal(cleanSearchInput("x".repeat(500)).length, 100);
  });

  it("doit borner la pagination", () => {
    // alors
    assert.deepEqual(pageOf({}), { size: 50, from: 0 });
    assert.deepEqual(pageOf({ size: 1000, from: -5 }), { size: 200, from: 0 });
    assert.deepEqual(pageOf({ size: 50, from: 1_000_000 }), { size: 50, from: 9_950 });
  });
});

describe("Préfixe des index", () => {
  describe("étant donné un environnement sans projet Firebase", () => {
    let saved;

    beforeEach(() => {
      saved = { ...process.env };
      delete process.env.GCLOUD_PROJECT;
      delete process.env.GCP_PROJECT;
    });

    afterEach(() => {
      process.env = saved;
    });

    it("doit échouer en nommant la variable manquante", () => {
      // alors
      assert.throws(() => indexPrefix(), /GCLOUD_PROJECT/);
    });

    it("doit prendre le projet Firebase, comme les autres apps du projet partagé, quand il est défini", () => {
      // quand
      process.env.GCLOUD_PROJECT = "aibs-partenaire-testing";

      // alors
      assert.equal(indexPrefix(), "aibs-partenaire-testing-");
    });
  });
});

describe("Filtres, période et tri", () => {
  it("doit ne garder que les valeurs connues des filtres des dossiers, en liste", () => {
    // alors
    assert.deepEqual(dossierTerms({ status: ["brouillon", "inconnu"], productId: "auto", assignedTo: ["u 1", "u1"] }), {
      status: ["brouillon"],
      productId: ["auto"],
      assignedTo: ["u1"],
      assureId: [],
    });
  });

  it("doit lire une période de suppression en ms ou en ISO, et l'ajouter à la requête avec les filtres", () => {
    // quand
    const period = periodOf("deletedAt", { from: "2026-01-01T00:00:00Z", to: 5 });

    // alors
    assert.deepEqual(period, { field: "deletedAt", gte: Date.parse("2026-01-01T00:00:00Z"), lte: 5 });

    // quand
    const query = buildSearchQuery("cab1", "", DOSSIER_SEARCH_FIELDS, {
      deleted: true,
      terms: { status: ["refuse"] },
      period,
    });

    // alors
    assert.deepEqual(query.bool.filter.slice(2), [
      { terms: { "status.keyword": ["refuse"] } },
      { range: { deletedAt: { gte: period.gte, lte: 5 } } },
    ]);
  });

  it("doit ne donner aucune période quand il n'y a pas de borne", () => {
    // alors
    assert.equal(periodOf("deletedAt", {}), null);
  });

  it("doit trier par les plus récents d'abord quand il n'y a pas de texte", () => {
    // alors
    assert.deepEqual(sortOf("", "deletedAt"), [
      { deletedAt: { order: "desc", missing: "_last", unmapped_type: "long" } },
    ]);
  });

  it("doit laisser le tri par pertinence quand il y a un texte", () => {
    // alors
    assert.deepEqual(sortOf("dupont", "deletedAt"), []);
  });
});
