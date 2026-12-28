// Validation du catalogue : le catalogue du dépôt est valide, un JSON invalide est détecté.
// Lancer avec : npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadCatalog, CATALOG_DIR } = require("../lib/ops/catalog.js");

/** Copie le catalogue du dépôt dans un dossier temporaire, après y avoir appliqué `mutate`. */
function withCatalog(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-"));
  fs.cpSync(CATALOG_DIR, dir, { recursive: true });
  mutate((relative, update) => {
    const file = path.join(dir, relative);
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify(update(json)));
  });
  try {
    return loadCatalog(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const questionnaire = "products/auto/questionnaire.json";

describe("Catalogue du dépôt", () => {
  it("doit être valide et contenir le produit Auto, les 14 extranets par défaut + les 5 assureurs de démo locale et des offres", () => {
    // quand
    const { catalog, issues } = loadCatalog();

    // alors
    assert.deepEqual(issues, []);
    assert.equal(catalog.insurers.length, 19);
    // Faux extranets du repo front (extension/demo-extranet*, ports 8090 à 8094).
    for (const id of [
      "assureur-test-local",
      "assureur-horizon-local",
      "assureur-atlas-local",
      "assureur-oyat-local",
      "assureur-zephir-local",
    ]) {
      assert.ok(
        catalog.insurers.some(i => i.id === id),
        id,
      );
    }
    assert.ok(catalog.plans.length >= 2);
    assert.deepEqual(
      catalog.products.map(p => p.id),
      ["auto"],
    );
  });

  it("doit déclarer un socle de 29 questions (`core`) dans le questionnaire Auto, validé par le produit", () => {
    // étant donné
    const { catalog } = loadCatalog();

    // quand
    const questions = catalog.products[0].questionnaireSchema.flatMap(s => s.questions);
    const core = questions.filter(q => q.core === true).map(q => q.canonicalPath);

    // alors
    assert.equal(core.length, 29);
    for (const path of [
      "client.lastName",
      "vehicle.registration",
      "driver.licenseType",
      "insuranceHistory.bonusMalus",
    ]) {
      assert.ok(core.includes(path), path);
    }
    // Les suites de la résiliation sont au socle, comme la question qui les conditionne.
    for (const path of [
      "insuranceHistory.terminatedByInsurer",
      "insuranceHistory.terminationReason",
      "insuranceHistory.terminationDate",
    ]) {
      assert.ok(core.includes(path), path);
    }
    assert.ok(!core.includes("vehicle.version"));
    assert.ok(questions.every(q => q.core === undefined || typeof q.core === "boolean"));
  });
});

describe("Validation : un JSON invalide est détecté", () => {
  it("doit signaler un canonicalPath absent du modèle canonique", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[0].questions[0].canonicalPath = "client.inconnu";
        return q;
      }),
    );

    // alors
    assert.ok(issues.some(i => i.file === questionnaire && /modèle canonique/.test(i.message)));
  });

  it("doit signaler un champ en double", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[0].questions[1].canonicalPath = q[0].questions[0].canonicalPath;
        return q;
      }),
    );

    // alors
    assert.ok(issues.some(i => /en double/.test(i.message)));
  });

  it("doit signaler un type de question invalide et un choix sans valeurs", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[0].questions[0].type = "inconnu";
        q[1].questions.find(x => x.type === "choice").choices = [];
        return q;
      }),
    );

    // alors
    assert.ok(issues.some(i => /type invalide/.test(i.message)));
    assert.ok(issues.some(i => /choices/.test(i.message)));
  });

  it("doit signaler une condition d'affichage qui référence un champ absent", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[0].questions[0].visibleIf = { path: "driver.profession", equals: "x" };
        q[3].questions = q[3].questions.filter(x => x.canonicalPath !== "insuranceHistory.currentlyInsured");
        return q;
      }),
    );

    // alors
    assert.ok(issues.some(i => /visibleIf/.test(i.message)));
  });

  it("doit signaler un « core » non booléen", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[0].questions[0].core = "oui";
        return q;
      }),
    );

    // alors
    assert.ok(issues.some(i => i.file === questionnaire && /« core » doit être un booléen/.test(i.message)));
  });

  it("doit signaler une question du socle conditionnée par une question hors socle", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit(questionnaire, q => {
        q[3].questions.find(x => x.canonicalPath === "insuranceHistory.wasTerminated").core = false;
        return q;
      }),
    );

    // alors
    assert.ok(
      issues.some(i =>
        /terminatedByInsurer : question du socle conditionnée par insuranceHistory\.wasTerminated/.test(i.message),
      ),
    );
  });

  it("doit signaler un synonyme qui pointe vers une garantie inconnue et un autre vers deux garanties", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit("products/auto/synonyms.json", s => {
        s.ZZZ = ["autre"];
        s.VOL.push("incendie");
        return s;
      }),
    );

    // alors
    assert.ok(issues.some(i => /code de garantie inconnu : ZZZ/.test(i.message)));
    assert.ok(issues.some(i => /ambiguë/.test(i.message)));
  });

  it("doit signaler un assureur dont les domaines ne couvrent pas l'URL et dont le produit est inconnu", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit("insurers/allianz.json", i => {
        i.extranetDomains = ["autre-domaine.example"];
        i.productsSupported = ["habitation"];
        return i;
      }),
    );

    // alors
    assert.ok(issues.some(i => /extranetDomains/.test(i.message)));
    assert.ok(issues.some(i => /produit inconnu/.test(i.message)));
  });

  it("doit refuser un extranet en http", () => {
    // quand
    const http = withCatalog(edit =>
      edit("insurers/allianz.json", i => {
        i.extranetUrl = "http://authentification-courtage.allianz.fr/";
        return i;
      }),
    );

    // alors
    assert.ok(http.issues.some(i => /https/.test(i.message)));
  });

  it("doit accepter un extranet en http sur localhost (démo locale)", () => {
    // quand
    const local = withCatalog(edit =>
      edit("insurers/allianz.json", i => {
        i.extranetUrl = "http://localhost:8090/index.html";
        i.extranetDomains = ["localhost:8090"];
        return i;
      }),
    );

    // alors
    assert.deepEqual(local.issues, []);
  });

  it("doit signaler un extranet sur localhost dont le domaine est déclaré sans le port", () => {
    // Comme dans l'extension : pour localhost, le port fait partie du domaine.
    // quand
    const noPort = withCatalog(edit =>
      edit("insurers/allianz.json", i => {
        i.extranetUrl = "http://localhost:8090/index.html";
        i.extranetDomains = ["localhost"];
        return i;
      }),
    );

    // alors
    assert.ok(noPort.issues.some(i => /ne couvre pas/.test(i.message)));
  });

  it("doit signaler une offre avec une limite invalide", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit("plans/essentiel.json", p => {
        p.limits.maxUtilisateurs = 0;
        return p;
      }),
    );

    // alors
    assert.ok(issues.some(i => i.file === "plans/essentiel.json"));
  });

  it("doit signaler une offre sans appareils par utilisateur ni délai de grâce valides", () => {
    // quand
    const { issues } = withCatalog(edit =>
      edit("plans/cabinet.json", p => {
        p.limits.maxAppareilsParUtilisateur = 0;
        delete p.limits.delaiGraceJours;
        return p;
      }),
    );

    // alors
    assert.ok(issues.some(i => /maxAppareilsParUtilisateur/.test(i.message)));
    assert.ok(issues.some(i => /delaiGraceJours/.test(i.message)));
  });

  it("doit signaler un fichier JSON mal formé", () => {
    // étant donné
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-"));
    fs.cpSync(CATALOG_DIR, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plans/cabinet.json"), "{ pas du json");
    try {
      // quand
      const { issues } = loadCatalog(dir);

      // alors
      assert.ok(issues.some(i => i.file === "plans/cabinet.json" && /illisible/.test(i.message)));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
