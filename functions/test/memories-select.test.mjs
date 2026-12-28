// Script ops `memories` : sélection des mémoires à purger.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { formatRow, hasCriteria, selectMemories } = require("../lib/ops/memories-select.js");

const NOW = new Date("2026-10-09T12:00:00Z");
const daysAgo = n => new Date(NOW.getTime() - n * 24 * 3600 * 1000);
const row = (key, overrides = {}) => ({
  key,
  origin: "https://extranet.assureur-a.fr",
  formFingerprint: "v1:0123456789abcd",
  version: 1,
  fieldCount: 12,
  hits: 3,
  failures: 0,
  invalidated: false,
  lastUsedAt: daysAgo(1),
  createdAt: daysAgo(30),
  ...overrides,
});

const rows = [
  row("a"),
  row("b", { invalidated: true, failures: 2 }),
  row("c", { origin: "https://courtiers.assureur-b.com", lastUsedAt: daysAgo(200) }),
  row("d", { lastUsedAt: null, createdAt: daysAgo(400) }),
  row("e", { lastUsedAt: null, createdAt: daysAgo(2) }),
];
const keys = criteria => selectMemories(rows, criteria, NOW).map(r => r.key);

describe("selectMemories", () => {
  it("doit ne rien sélectionner sans critère : purger ne vide jamais toute la mémoire partagée", () => {
    // alors
    assert.equal(hasCriteria({}), false);
    assert.equal(hasCriteria({ invalidated: false }), false);
    assert.deepEqual(keys({}), []);
  });

  it("doit sélectionner la mémoire de la clé demandée", () => {
    // alors
    assert.deepEqual(keys({ key: "c" }), ["c"]);
  });

  it("doit sélectionner les mémoires de l'origine demandée", () => {
    // alors
    assert.deepEqual(keys({ origin: "https://courtiers.assureur-b.com" }), ["c"]);
  });

  it("doit sélectionner les mémoires invalidées", () => {
    // alors
    assert.deepEqual(keys({ invalidated: true }), ["b"]);
  });

  it("doit ne rien sélectionner quand la clé est inconnue", () => {
    // alors
    assert.deepEqual(keys({ key: "zzz" }), []);
  });

  it("doit sélectionner les mémoires sans utilisation depuis plus de N jours (la date de création sert à défaut)", () => {
    // alors
    assert.deepEqual(keys({ olderThanDays: 180 }), ["c", "d"]);
    assert.deepEqual(keys({ olderThanDays: 0 }), ["a", "b", "c", "d", "e"]);
    assert.deepEqual(keys({ olderThanDays: 500 }), []);
  });

  it("doit cumuler les critères : ils doivent tous correspondre", () => {
    // alors
    assert.deepEqual(keys({ origin: "https://extranet.assureur-a.fr", olderThanDays: 180 }), ["d"]);
    assert.deepEqual(keys({ origin: "https://courtiers.assureur-b.com", invalidated: true }), []);
  });
});

describe("formatRow", () => {
  it("doit résumer une mémoire sur une ligne, en signalant celle qui est invalidée", () => {
    // quand
    const line = formatRow(row("b", { invalidated: true, failures: 2 }));

    // alors
    assert.match(
      line,
      /^b {2}https:\/\/extranet\.assureur-a\.fr {2}v1:0123456789abcd {2}v1 {2}12 champs {2}3 utilisation\(s\) {2}2 échec\(s\) {2}INVALIDÉE/,
    );
  });

  it("doit donner la date de la dernière utilisation", () => {
    // alors
    assert.match(formatRow(row("a")), /dernière utilisation 2026-10-08/);
  });

  it("doit mettre un tiret quand la mémoire n'a jamais servi", () => {
    // alors
    assert.match(formatRow(row("d", { lastUsedAt: null })), /dernière utilisation —/);
  });
});
