// Suffixes publics : un extranet ne peut pas être déclaré sur un domaine où n'importe qui obtient un sous-domaine.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isPublicSuffix } = require("../lib/shared/index.js");

describe("isPublicSuffix", () => {
  it("reconnaît les hébergeurs et les seconds niveaux ouverts à tous", () => {
    for (const domain of ["github.io", "web.app", "vercel.app", "asso.fr", "gouv.fr", "com.tn", "co.uk", "org.au"]) {
      assert.equal(isPublicSuffix(domain), true, domain);
    }
  });

  it("normalise la casse, les espaces, le joker et le point final", () => {
    for (const domain of ["  GitHub.IO ", "*.web.app", ".vercel.app", "co.uk."]) {
      assert.equal(isPublicSuffix(domain), true, domain);
    }
  });

  it("un vrai domaine d'assureur n'est pas un suffixe public", () => {
    for (const domain of ["allianz.fr", "extranet.oyat-assurances.fr", "monsite.github.io", "localhost", "fr"]) {
      assert.equal(isPublicSuffix(domain), false, domain);
    }
  });
});
