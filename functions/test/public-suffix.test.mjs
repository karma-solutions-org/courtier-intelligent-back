// Suffixes publics : un extranet ne peut pas être déclaré sur un domaine où n'importe qui obtient un sous-domaine.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isPublicSuffix } = require("../lib/shared/index.js");

describe("isPublicSuffix", () => {
  it("doit reconnaître les hébergeurs et les seconds niveaux ouverts à tous", () => {
    // alors
    for (const domain of ["github.io", "web.app", "vercel.app", "asso.fr", "gouv.fr", "com.tn", "co.uk", "org.au"]) {
      assert.equal(isPublicSuffix(domain), true, domain);
    }
  });

  it("doit normaliser la casse, les espaces, le joker et le point final", () => {
    // alors
    for (const domain of ["  GitHub.IO ", "*.web.app", ".vercel.app", "co.uk."]) {
      assert.equal(isPublicSuffix(domain), true, domain);
    }
  });

  it("doit ne pas prendre un vrai domaine d'assureur pour un suffixe public", () => {
    // alors
    for (const domain of ["allianz.fr", "extranet.oyat-assurances.fr", "monsite.github.io", "localhost", "fr"]) {
      assert.equal(isPublicSuffix(domain), false, domain);
    }
  });
});
