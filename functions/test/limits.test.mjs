// Limites effectives d'un cabinet (offre + surcharge) et délai de grâce après une baisse d'offre.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { computeEffectiveLimits, FALLBACK_LIMITS } = require("../lib/shared/index.js");
const { graceUpdate } = require("../lib/core/seats.utils.js");
const { Timestamp } = require("firebase-admin/firestore");

const essentiel = {
  limits: {
    maxUtilisateurs: 3,
    resetsAppareilParMois: 2,
    appelsIaParMois: 200,
    appelsPlaqueParMois: 100,
    maxAppareilsParUtilisateur: 1,
    delaiGraceJours: 14,
  },
};

describe("computeEffectiveLimits", () => {
  it("doit reprendre les limites de l'offre", () => {
    // alors
    assert.deepEqual(computeEffectiveLimits(essentiel), essentiel.limits);
  });

  it("doit passer de 3 à 6 sièges par surcharge, sans toucher aux autres limites", () => {
    // alors
    assert.deepEqual(computeEffectiveLimits(essentiel, { maxUtilisateurs: 6 }), {
      ...essentiel.limits,
      maxUtilisateurs: 6,
    });
  });

  it("doit respecter une surcharge à 0 (elle ne retombe pas sur l’offre)", () => {
    // alors
    assert.equal(computeEffectiveLimits(essentiel, { resetsAppareilParMois: 0 }).resetsAppareilParMois, 0);
  });

  it("doit appliquer les limites par défaut quand il n’y a pas d’offre (catalogue non publié)", () => {
    // alors
    assert.deepEqual(computeEffectiveLimits(null), FALLBACK_LIMITS);
  });

  describe("étant donné une offre publiée avant les appareils multiples et le délai de grâce par offre", () => {
    const ancienne = { limits: { maxUtilisateurs: 3, resetsAppareilParMois: 2, appelsIaParMois: 200 } };

    it("doit lui donner les valeurs par défaut", () => {
      // quand
      const limits = computeEffectiveLimits(ancienne);

      // alors
      assert.equal(limits.maxAppareilsParUtilisateur, 1);
      assert.equal(limits.delaiGraceJours, 14);
      assert.equal(limits.appelsPlaqueParMois, 100);
    });

    it("doit appliquer la surcharge d'une limite absente de l'offre", () => {
      // alors
      assert.equal(computeEffectiveLimits(ancienne, { maxAppareilsParUtilisateur: 2 }).maxAppareilsParUtilisateur, 2);
    });
  });
});

describe("graceUpdate (délai de grâce)", () => {
  it("doit ouvrir le délai quand les membres actifs dépassent la limite", () => {
    // quand
    const update = graceUpdate(5, 3, null);

    // alors
    assert.ok(update.graceEndsAt.toMillis() > Date.now());
  });

  it("doit appliquer le délai de grâce de l'offre", () => {
    // quand
    const update = graceUpdate(5, 3, null, 30);

    // alors
    const days = (update.graceEndsAt.toMillis() - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30);
  });

  describe("étant donné un délai déjà ouvert", () => {
    const inTheFuture = Timestamp.fromMillis(Date.now() + 86_400_000);

    it("doit ne pas le prolonger", () => {
      // alors
      assert.deepEqual(graceUpdate(5, 3, inTheFuture), {});
    });

    it("doit le refermer dès que le cabinet rentre dans sa limite", () => {
      // alors
      assert.ok("graceEndsAt" in graceUpdate(3, 3, inTheFuture));
    });
  });

  it("doit ne rien changer quand le cabinet est dans sa limite et qu'aucun délai n'est ouvert", () => {
    // alors
    assert.deepEqual(graceUpdate(3, 3, null), {});
  });
});
