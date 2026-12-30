// Les émulateurs des tests E2E du front (courtier-intelligent, D-05) : régénère les règles depuis le front,
// compile les functions, démarre les émulateurs (auth, firestore, functions, storage) du projet
// demo-courtier-intelligent, y publie le catalogue, exécute la commande donnée, puis les arrête.
//
//   node ../../courtier-intelligent-back/functions/scripts/emulators-e2e.mjs <commande…>
//
// La commande tourne dans le dossier d'où le script est lancé (le front), avec les variables
// FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST… posées par `firebase emulators:exec`.
// Un faux service d'IA répond au chat (scripts/fake-ia.mjs) : aucun appel à Gemini, aucune clé.
// Le catalogue (ci_plans, ci_insurers, ci_products, ci_guaranteeSynonyms) est publié une fois : les tests
// du front vident le reste avant chaque test et injectent leurs propres données.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const _FUNCTIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const _ROOT = path.resolve(_FUNCTIONS, "..");
// Même version que les scripts de test du backend.
const _FIREBASE_TOOLS = "firebase-tools@15.32.1";
const _PROJECT = "demo-courtier-intelligent";

const _command = process.argv.slice(2).join(" ");
if (!_command) {
  console.error("Usage : node emulators-e2e.mjs <commande…>");
  process.exit(1);
}

function _run(command, cwd) {
  const { status } = spawnSync(command, { cwd, shell: true, stdio: "inherit" });
  if (status !== 0) {
    process.exit(status ?? 1);
  }
}

// Les règles des émulateurs viennent du front voisin, comme pour `npm test`.
_run("node scripts/build-rules.mjs", _FUNCTIONS);
// `tsc` seul, comme test:integration : sync-shared refuserait une copie du front en cours de modification.
_run("npx tsc", _FUNCTIONS);

// Processus à part : `spawnSync` bloque celui-ci. Il s'arrête avec ce script, quelle que soit l'issue.
const _ia = spawn(process.execPath, [path.join(_FUNCTIONS, "scripts", "fake-ia.mjs")], { stdio: "inherit" });
// `unref` : il n'empêche pas ce script de se terminer.
_ia.unref();
process.on("exit", () => _ia.kill());

const _seed = `node ${path.join(_FUNCTIONS, "lib", "ops", "seed-catalog.js")} --emulator`;
_run(
  `npx --yes ${_FIREBASE_TOOLS} emulators:exec --only auth,firestore,functions,storage --project ${_PROJECT} ` +
    `--config ${path.join(_ROOT, "firebase.json")} "${_seed} && ${_command}"`,
  process.cwd(),
);
