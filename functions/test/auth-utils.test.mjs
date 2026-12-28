// Identifiants reçus du client et placés dans un chemin Firestore ou Storage.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { requireId } = require("../lib/core/auth.utils.js");

describe("requireId", () => {
  it("doit accepter un identifiant Firestore ordinaire, sans les espaces autour", () => {
    // alors
    assert.equal(requireId(" Wv5zvDdYnr6ooXWPgFYz ", "dossier"), "Wv5zvDdYnr6ooXWPgFYz");
    assert.equal(requireId("cab-assureur-a", "assureur"), "cab-assureur-a");
  });

  it("doit refuser un identifiant qui ajouterait des segments au chemin ou que Firestore réserve", () => {
    // alors
    for (const value of ["a/b", "dossier/ci_documents/x", ".", "..", "__name__"]) {
      assert.throws(() => requireId(value, "dossier"), { code: "invalid-argument" }, value);
    }
  });

  it("doit refuser un identifiant vide ou qui n'est pas un texte", () => {
    // alors
    assert.throws(() => requireId("   ", "dossier"), { code: "invalid-argument" });
    assert.throws(() => requireId(42, "dossier"), { code: "invalid-argument" });
  });

  it("doit refuser un identifiant de plus de 200 caractères au lieu de le tronquer", () => {
    // alors
    assert.throws(() => requireId("x".repeat(201), "dossier"), { code: "invalid-argument" });
  });

  it("doit accepter un identifiant de 200 caractères", () => {
    // alors
    assert.equal(requireId("x".repeat(200), "dossier").length, 200);
  });
});
