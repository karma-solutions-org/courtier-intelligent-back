// Tests des règles Storage dans l'emulator : logo du cabinet (admins), devis joints aux offres (E9-5), isolation.
// Lancer avec : npm test
import { after, before, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc, Timestamp } from "firebase/firestore";
import { deleteObject, getBytes, ref, uploadBytes } from "firebase/storage";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let env;

const MEMBERS = {
  "admin-a": { cabinet: "A", role: "admin", authTime: 1_790_000_001 },
  "courtier-a": { cabinet: "A", role: "courtier", authTime: 1_790_000_002 },
  "courtier-b": { cabinet: "B", role: "courtier", authTime: 1_790_000_003 },
};

/** Le client Storage d'un membre, depuis l'appareil de sa session (ou un autre `authTime`). */
function storageOf(uid, authTime = MEMBERS[uid].authTime) {
  const { cabinet, role } = MEMBERS[uid];
  return env.authenticatedContext(uid, { ci_cabinet_id: cabinet, ci_role: role, auth_time: authTime }).storage();
}

const DEVIS = "cabinets/A/dossiers/d1/devis";
const file = (bytes, contentType) => [new Uint8Array(bytes), { contentType }];
const pdf = (size = 1024) => file(size, "application/pdf");
const upload = (storage, filePath, [bytes, metadata]) => uploadBytes(ref(storage, filePath), bytes, metadata);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-courtier-intelligent",
    firestore: { rules: fs.readFileSync(path.join(root, "firestore.rules"), "utf8") },
    storage: { rules: fs.readFileSync(path.join(root, "storage.rules"), "utf8") },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    for (const cabinet of ["A", "B"]) await setDoc(doc(db, `ci_cabinets/${cabinet}`), { name: cabinet, active: true });
    for (const [uid, member] of Object.entries(MEMBERS)) {
      await setDoc(doc(db, `ci_cabinets/${member.cabinet}/ci_members/${uid}`), {
        role: member.role,
        status: "active",
        session: { id: uid, authTime: member.authTime, lastSeen: Timestamp.now() },
      });
    }
  });
});

after(async () => env.cleanup());

// clearStorage ne vide que la racine du bucket : un fichier envoyé reste là pour les tests suivants, et un devis ou un
// document ne se remplace pas. Chaque test envoie donc ses fichiers sous des noms à lui.

describe("Devis joint à une offre (E9-5)", () => {
  it("doit laisser un membre du cabinet envoyer un devis PDF, JPG ou PNG, et le relire", async () => {
    // étant donné
    const storage = storageOf("courtier-a");

    // alors
    await assertSucceeds(upload(storage, `${DEVIS}/assureur-a-1.pdf`, pdf()));
    await assertSucceeds(upload(storage, `${DEVIS}/assureur-a-2.jpg`, file(10, "image/jpeg")));
    await assertSucceeds(upload(storage, `${DEVIS}/assureur-a-3.png`, file(10, "image/png")));
    await assertSucceeds(getBytes(ref(storage, `${DEVIS}/assureur-a-1.pdf`)));
  });

  it("doit refuser un autre type de fichier", async () => {
    // étant donné
    const storage = storageOf("courtier-a");

    // alors
    await assertFails(upload(storage, `${DEVIS}/script.html`, file(10, "text/html")));
    await assertFails(upload(storage, `${DEVIS}/devis.exe`, file(10, "application/octet-stream")));
  });

  it("doit refuser un fichier de plus de 10 Mo", async () => {
    // étant donné
    const storage = storageOf("courtier-a");

    // alors
    await assertFails(upload(storage, `${DEVIS}/gros.pdf`, pdf(10 * 1024 * 1024 + 1)));
  });

  it("doit refuser un nom de fichier douteux", async () => {
    // étant donné
    const storage = storageOf("courtier-a");

    // alors
    await assertFails(upload(storage, `${DEVIS}/.cache.pdf`, pdf()));
    await assertFails(upload(storage, `${DEVIS}/mon devis.pdf`, pdf()));
  });

  it("doit refuser de remplacer ou de supprimer un devis envoyé", async () => {
    // étant donné
    const storage = storageOf("courtier-a");
    await assertSucceeds(upload(storage, `${DEVIS}/remplace-1.pdf`, pdf()));

    // alors
    await assertFails(upload(storage, `${DEVIS}/remplace-1.pdf`, pdf(2048)));
    await assertFails(deleteObject(ref(storage, `${DEVIS}/remplace-1.pdf`)));
  });

  it("doit en refuser l'accès à un autre cabinet, et à un autre appareil du même compte", async () => {
    // étant donné
    await assertSucceeds(upload(storageOf("courtier-a"), `${DEVIS}/isole-1.pdf`, pdf()));

    // alors
    await assertFails(getBytes(ref(storageOf("courtier-b"), `${DEVIS}/isole-1.pdf`)));
    await assertFails(upload(storageOf("courtier-b"), `${DEVIS}/intrus.pdf`, pdf()));
    await assertFails(getBytes(ref(storageOf("courtier-a", 1_790_009_999), `${DEVIS}/isole-1.pdf`)));
  });
});

describe("Logo du cabinet", () => {
  it("doit laisser un admin envoyer une image de moins de 2 Mo", async () => {
    // alors
    await assertSucceeds(upload(storageOf("admin-a"), "cabinets/A/logo/logo", file(100, "image/png")));
  });

  it("doit refuser à l'admin un fichier qui n'est pas une image, ou une image de 2 Mo", async () => {
    // alors
    await assertFails(upload(storageOf("admin-a"), "cabinets/A/logo/logo", file(100, "application/pdf")));
    await assertFails(upload(storageOf("admin-a"), "cabinets/A/logo/logo", file(2 * 1024 * 1024, "image/png")));
  });

  it("doit laisser un courtier le lire, mais pas le remplacer (la règle générale ne contourne plus celle du logo)", async () => {
    // étant donné
    await assertSucceeds(upload(storageOf("admin-a"), "cabinets/A/logo/logo", file(100, "image/png")));

    // alors
    await assertFails(upload(storageOf("courtier-a"), "cabinets/A/logo/logo", file(100, "image/png")));
    await assertSucceeds(getBytes(ref(storageOf("courtier-a"), "cabinets/A/logo/logo")));
  });
});

describe("Autres fichiers du cabinet", () => {
  /** Documents des dossiers (E12) : PDF/JPG/PNG de 10 Mo maximum, nom simple, création seule, membres du cabinet. */
  const DOCS = "cabinets/A/dossiers/d1/documents";

  it("doit laisser un membre envoyer un document de dossier PDF ou JPG, et le relire", async () => {
    // alors
    await assertSucceeds(upload(storageOf("courtier-a"), `${DOCS}/carte-grise.pdf`, pdf()));
    await assertSucceeds(upload(storageOf("courtier-a"), `${DOCS}/permis.jpg`, file(100, "image/jpeg")));
    await assertSucceeds(getBytes(ref(storageOf("courtier-a"), `${DOCS}/carte-grise.pdf`)));
  });

  it("doit refuser à un autre cabinet de lire ou d'envoyer un document de dossier", async () => {
    // étant donné
    await assertSucceeds(upload(storageOf("courtier-a"), `${DOCS}/isole-1.pdf`, pdf()));

    // alors
    await assertFails(getBytes(ref(storageOf("courtier-b"), `${DOCS}/isole-1.pdf`)));
    await assertFails(upload(storageOf("courtier-b"), `${DOCS}/autre.pdf`, pdf()));
  });

  it("doit refuser de remplacer ou de supprimer un document de dossier envoyé", async () => {
    // étant donné
    await assertSucceeds(upload(storageOf("courtier-a"), `${DOCS}/remplace-1.pdf`, pdf()));

    // alors
    await assertFails(upload(storageOf("courtier-a"), `${DOCS}/remplace-1.pdf`, pdf()));
    await assertFails(deleteObject(ref(storageOf("courtier-a"), `${DOCS}/remplace-1.pdf`)));
  });

  it("doit refuser un document de dossier d'un autre type, de plus de 10 Mo, au nom douteux ou dans un sous-dossier", async () => {
    // alors
    await assertFails(upload(storageOf("courtier-a"), `${DOCS}/script.html`, file(100, "text/html")));
    await assertFails(upload(storageOf("courtier-a"), `${DOCS}/gros.pdf`, pdf(10 * 1024 * 1024 + 1)));
    await assertFails(upload(storageOf("courtier-a"), `${DOCS}/.cache`, pdf()));
    await assertFails(upload(storageOf("courtier-a"), `${DOCS}/sous/dossier.pdf`, pdf()));
  });

  it("doit refuser tout autre emplacement, même à un admin du cabinet", async () => {
    // alors
    await assertFails(upload(storageOf("admin-a"), "cabinets/A/divers/fichier.pdf", pdf()));
    await assertFails(upload(storageOf("admin-a"), "cabinets/A/dossiers/d1/fichier.pdf", pdf()));
  });
});
