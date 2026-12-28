// Adresse de l'app dans les liens d'email : jamais une adresse choisie librement par le client.
import { describe, it, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { APP_ORIGINS, trustedAppOrigin } = require("../lib/core/config.js");

describe("trustedAppOrigin", () => {
  const emulator = process.env.FUNCTIONS_EMULATOR;
  afterEach(() => {
    if (emulator === undefined) delete process.env.FUNCTIONS_EMULATOR;
    else process.env.FUNCTIONS_EMULATOR = emulator;
  });

  it("doit garder une adresse de l'app", () => {
    // alors
    assert.equal(trustedAppOrigin(`${APP_ORIGINS[1]}/`), APP_ORIGINS[1]);
  });

  it("doit remplacer une autre adresse, localhost compris, par celle de l'app hors des emulators", () => {
    // étant donné
    delete process.env.FUNCTIONS_EMULATOR;

    // alors
    for (const value of ["https://phishing.example", "http://localhost:4200", undefined, 42]) {
      assert.equal(trustedAppOrigin(value), APP_ORIGINS[0], String(value));
    }
  });

  describe("étant donné une function lancée dans les emulators", () => {
    beforeEach(() => {
      process.env.FUNCTIONS_EMULATOR = "true";
    });

    it("doit accepter localhost", () => {
      // alors
      assert.equal(trustedAppOrigin("http://localhost:4200"), "http://localhost:4200");
    });

    it("doit remplacer un domaine qui commence seulement par localhost", () => {
      // alors
      assert.equal(trustedAppOrigin("http://localhost.evil.example"), APP_ORIGINS[0]);
    });
  });
});
