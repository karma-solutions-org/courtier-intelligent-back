// Tests des règles Firestore dans l'emulator : isolation des cabinets, rôles, session unique.
// Lancer avec : npm run test
import { after, before, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from "firebase/firestore";

const rulesPath = process.env.RULES_PATH
  ? path.resolve(process.env.RULES_PATH)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../firestore.rules");
let env;

// Chaque membre a une session ouverte, liée à l'heure de connexion (auth_time) de son appareil.
const MEMBERS = {
  "admin-a": { cabinet: "A", role: "admin", authTime: 1_790_000_001 },
  "courtier-a": { cabinet: "A", role: "courtier", authTime: 1_790_000_002 },
  "admin-b": { cabinet: "B", role: "admin", authTime: 1_790_000_003 },
};
/** Heure de connexion d'un autre appareil qui se connecte avec le même compte. */
const OTHER_DEVICE_AUTH_TIME = 1_790_009_999;

/**
 * Le client Firestore d'un membre, connecté depuis l'appareil dont la connexion date de [authTime]
 * (celui de sa session par défaut). Les claims ci_ sont ceux du compte : identiques sur tous ses appareils.
 */
function as(uid, authTime = MEMBERS[uid].authTime) {
  const { cabinet, role } = MEMBERS[uid];
  return env.authenticatedContext(uid, { ci_cabinet_id: cabinet, ci_role: role, auth_time: authTime }).firestore();
}
const adminA = () => as("admin-a");
const courtierA = () => as("courtier-a");
const adminB = () => as("admin-b");
const noCabinet = () => env.authenticatedContext("sans-cabinet", {}).firestore();
const otherAppAdmin = () => env.authenticatedContext("autre-app", { admin: true, role: "SUPER_ADMIN" }).firestore();
const anonymous = () => env.unauthenticatedContext().firestore();

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-courtier-intelligent",
    firestore: { rules: fs.readFileSync(rulesPath, "utf8") },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    for (const cabinet of ["A", "B"]) {
      await setDoc(doc(db, `ci_cabinets/${cabinet}`), {
        name: `Cabinet ${cabinet}`,
        active: true,
        planId: "essentiel",
        limits: { maxUtilisateurs: 3, resetsAppareilParMois: 2 },
      });
      await setDoc(doc(db, `ci_cabinets/${cabinet}/ci_dossiers/d1`), { status: "brouillon" });
      await setDoc(doc(db, `ci_cabinets/${cabinet}/ci_dossiers/d1/ci_events/e1`), { type: "created" });
    }
    for (const [uid, member] of Object.entries(MEMBERS)) {
      await setDoc(doc(db, `ci_cabinets/${member.cabinet}/ci_members/${uid}`), {
        role: member.role,
        status: "active",
        session: { id: `appareil-${uid}`, authTime: member.authTime, appareil: "Chrome", lastSeen: Timestamp.now() },
      });
    }
    await setDoc(doc(db, "ci_products/auto"), { name: "Auto" });
  });
});

after(async () => {
  await env.cleanup();
});

describe("Isolation des cabinets", () => {
  it("doit laisser un membre lire son cabinet et ses dossiers", async () => {
    // alors
    await assertSucceeds(getDoc(doc(courtierA(), "ci_cabinets/A")));
    await assertSucceeds(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1")));
  });

  it("doit ne rien laisser lire du cabinet B à un membre du cabinet A", async () => {
    // alors
    await assertFails(getDoc(doc(adminA(), "ci_cabinets/B")));
    await assertFails(getDoc(doc(adminA(), "ci_cabinets/B/ci_dossiers/d1")));
    await assertFails(getDoc(doc(adminA(), "ci_cabinets/B/ci_members/admin-b")));
    await assertFails(getDoc(doc(adminA(), "ci_cabinets/B/ci_dossiers/d1/ci_events/e1")));
  });

  it("doit ne rien laisser écrire dans le cabinet B à un membre du cabinet A", async () => {
    // alors
    await assertFails(setDoc(doc(adminA(), "ci_cabinets/B/ci_dossiers/d2"), { status: "brouillon" }));
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/B"), { name: "Piraté" }));
  });

  it("doit ne laisser lire aucun cabinet à un compte sans cabinet", async () => {
    // alors
    await assertFails(getDoc(doc(noCabinet(), "ci_cabinets/A")));
    await assertFails(getDoc(doc(noCabinet(), "ci_cabinets/A/ci_dossiers/d1")));
  });

  it("doit ne donner aucun droit aux claims génériques d'une autre application", async () => {
    // alors
    await assertFails(getDoc(doc(otherAppAdmin(), "ci_cabinets/A")));
    await assertFails(setDoc(doc(otherAppAdmin(), "ci_products/auto"), { name: "Piraté" }));
  });

  it("doit ne rien laisser lire à un visiteur non connecté", async () => {
    // alors
    await assertFails(getDoc(doc(anonymous(), "ci_cabinets/A")));
    await assertFails(getDoc(doc(anonymous(), "ci_products/auto")));
  });
});

describe("Un seul appareil par utilisateur", () => {
  it("doit refuser tout accès à un deuxième appareil, même avec le bon compte et les mêmes claims", async () => {
    // étant donné
    const autreAppareil = as("courtier-a", OTHER_DEVICE_AUTH_TIME);

    // alors
    await assertFails(getDoc(doc(autreAppareil, "ci_cabinets/A")));
    await assertFails(getDoc(doc(autreAppareil, "ci_cabinets/A/ci_dossiers/d1")));
    await assertFails(setDoc(doc(autreAppareil, "ci_cabinets/A/ci_dossiers/d2"), { status: "brouillon" }));
  });

  it("doit retirer l'accès à un membre quand sa session est fermée", async () => {
    // quand
    await env.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), "ci_cabinets/A/ci_members/courtier-a"), { session: null });
    });

    // alors
    await assertFails(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1")));
  });

  it("doit accepter le signal de vie qu'un membre envoie pour sa session", async () => {
    // alors
    await assertSucceeds(
      updateDoc(doc(courtierA(), "ci_cabinets/A/ci_members/courtier-a"), { "session.lastSeen": serverTimestamp() }),
    );
  });

  it("doit refuser que le signal de vie modifie la session, le rôle ou l'heure", async () => {
    // étant donné
    const me = doc(courtierA(), "ci_cabinets/A/ci_members/courtier-a");

    // alors
    await assertFails(updateDoc(me, { "session.id": "session-pirate" }));
    await assertFails(updateDoc(me, { "session.authTime": OTHER_DEVICE_AUTH_TIME }));
    await assertFails(updateDoc(me, { role: "admin" }));
    await assertFails(updateDoc(me, { "session.lastSeen": Timestamp.fromMillis(Date.now() + 3600_000) }));
  });

  it("doit refuser le signal de vie envoyé depuis un autre appareil du même compte", async () => {
    // alors
    await assertFails(
      updateDoc(doc(as("courtier-a", OTHER_DEVICE_AUTH_TIME), "ci_cabinets/A/ci_members/courtier-a"), {
        "session.lastSeen": serverTimestamp(),
      }),
    );
  });

  it("doit refuser qu'un collègue, même admin, entretienne la session d'un membre", async () => {
    // alors
    await assertFails(
      updateDoc(doc(adminA(), "ci_cabinets/A/ci_members/courtier-a"), { "session.lastSeen": serverTimestamp() }),
    );
  });
});

describe("Droits dans un cabinet", () => {
  it("doit refuser qu'un courtier crée un dossier directement (functions dossiers-creer)", async () => {
    // alors
    await assertFails(setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d2"), { status: "brouillon" }));
  });

  it("doit refuser qu'un courtier modifie les informations du cabinet", async () => {
    // alors
    await assertFails(updateDoc(doc(courtierA(), "ci_cabinets/A"), { name: "Nouveau nom" }));
  });

  it("doit laisser l'admin modifier les informations de son cabinet", async () => {
    // alors
    await assertSucceeds(updateDoc(doc(adminA(), "ci_cabinets/A"), { name: "Nouveau nom", orias: "12345678" }));
  });

  it("doit refuser que l'admin augmente la limite d'utilisateurs de son offre", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { "limits.maxUtilisateurs": 87 }));
    await assertFails(
      updateDoc(doc(adminA(), "ci_cabinets/A"), { limits: { maxUtilisateurs: 87, resetsAppareilParMois: 2 } }),
    );
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { overrides: { maxUtilisateurs: 87 } }));
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { planId: "illimite" }));
  });

  it("doit refuser que l'admin remette à zéro son quota de réinitialisations ou son délai de grâce", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { deviceResets: { month: "2026-10", count: 0 } }));
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { graceEndsAt: null }));
  });

  it("doit laisser l'admin choisir les assureurs et produits actifs de son cabinet", async () => {
    // alors
    await assertSucceeds(
      updateDoc(doc(adminA(), "ci_cabinets/A"), { enabledInsurers: ["axa"], enabledProducts: ["auto"] }),
    );
  });

  it("doit laisser l'admin cocher des extranets différents pour chaque produit, et garder chaque liste", async () => {
    // étant donné
    const cabinet = doc(adminA(), "ci_cabinets/A");

    // quand
    await assertSucceeds(updateDoc(cabinet, { insurersByProduct: { auto: ["oyat"], habitation: ["axa"] } }));

    // alors
    assert.deepEqual((await getDoc(cabinet)).get("insurersByProduct"), { auto: ["oyat"], habitation: ["axa"] });
  });

  it("doit refuser qu'un courtier coche les extranets d'un produit", async () => {
    // alors
    await assertFails(updateDoc(doc(courtierA(), "ci_cabinets/A"), { insurersByProduct: { auto: ["oyat"] } }));
  });

  it("doit refuser des extranets par produit qui ne sont pas rangés par produit, ou trop nombreux", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { insurersByProduct: ["oyat"] }));
    const tooMany = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`produit-${i}`, []]));
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { insurersByProduct: tooMany }));
  });

  it("doit refuser qu'un courtier choisisse les assureurs actifs du cabinet", async () => {
    // alors
    await assertFails(updateDoc(doc(courtierA(), "ci_cabinets/A"), { enabledInsurers: ["axa"] }));
  });

  it("doit laisser l'admin choisir les assureurs à clic final automatique", async () => {
    // alors
    await assertSucceeds(updateDoc(doc(adminA(), "ci_cabinets/A"), { autoSubmitInsurers: ["axa"] }));
  });

  it("doit refuser des assureurs à clic final automatique qui ne forment pas une liste bornée", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { autoSubmitInsurers: "axa" }));
    await assertFails(
      updateDoc(doc(adminA(), "ci_cabinets/A"), { autoSubmitInsurers: Array.from({ length: 101 }, (_, i) => `a${i}`) }),
    );
  });

  it("doit refuser qu'un courtier choisisse les assureurs à clic final automatique", async () => {
    // alors
    await assertFails(updateDoc(doc(courtierA(), "ci_cabinets/A"), { autoSubmitInsurers: ["axa"] }));
  });

  it("doit refuser que l'admin change l'activation ou le propriétaire de son cabinet", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { active: false }));
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A"), { ownerUid: "quelquun" }));
  });

  it("doit refuser la création d'un membre depuis le client, même par un admin", async () => {
    // alors
    await assertFails(setDoc(doc(adminA(), "ci_cabinets/A/ci_members/intrus"), { role: "admin", status: "active" }));
  });

  it("doit refuser la promotion d'un membre depuis le client, même par un admin", async () => {
    // alors
    await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A/ci_members/courtier-a"), { role: "admin" }));
  });

  it("doit refuser qu'un courtier écrive un job ou une offre (functions tarification-*)", async () => {
    // alors
    await assertFails(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_quoteJobs/assureur-a"), { status: "requested" }),
    );
    await assertFails(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_offers/assureur-a"), {
        premiumAnnual: 842,
        source: "manual",
      }),
    );
  });

  it("doit laisser un courtier lire les jobs et les offres", async () => {
    // alors
    await assertSucceeds(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_quoteJobs/assureur-a")));
    await assertSucceeds(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_offers/assureur-a")));
  });

  it("doit refuser qu'un courtier écrive un document du dossier (functions documents-*)", async () => {
    // alors
    await assertFails(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_documents/doc1"), { type: "carte_grise" }),
    );
  });

  it("doit refuser qu'un courtier écrive dans une collection inconnue ou dans les compteurs", async () => {
    // alors
    await assertFails(setDoc(doc(courtierA(), "ci_cabinets/A/collection-inconnue/x"), { a: 1 }));
    await assertFails(setDoc(doc(courtierA(), "ci_cabinets/A/ci_counters/ci_dossiers"), { value: 999 }));
  });

  it("doit laisser un courtier ajouter une note signée de lui à l'historique d'un dossier", async () => {
    // alors
    await assertSucceeds(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_events/e2"), { type: "note", by: "courtier-a" }),
    );
  });

  it("doit refuser à l'historique un événement autre qu'une note, ou signé d'un collègue", async () => {
    // alors
    await assertFails(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_events/e3"), {
        type: "status_changed",
        by: "courtier-a",
      }),
    );
    await assertFails(
      setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_events/e4"), { type: "note", by: "admin-a" }),
    );
  });

  it("doit refuser la modification d'un événement déjà dans l'historique", async () => {
    // alors
    await assertFails(updateDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1/ci_events/e1"), { type: "modifié" }));
  });
});

describe("Cabinet désactivé", () => {
  describe("étant donné le cabinet A désactivé", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context => {
        await updateDoc(doc(context.firestore(), "ci_cabinets/A"), { active: false });
      });
    });

    it("doit ne plus rien laisser lire ni écrire à ses membres", async () => {
      // alors
      await assertFails(getDoc(doc(adminA(), "ci_cabinets/A")));
      await assertFails(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1")));
      await assertFails(setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d2"), { status: "brouillon" }));
    });

    it("doit garder l'accès des autres cabinets", async () => {
      // alors
      await assertSucceeds(getDoc(doc(adminB(), "ci_cabinets/B/ci_dossiers/d1")));
    });
  });
});

describe("Catalogue global", () => {
  it("doit laisser un utilisateur connecté le lire", async () => {
    // alors
    await assertSucceeds(getDoc(doc(courtierA(), "ci_products/auto")));
  });

  it("doit refuser sa modification depuis le client, même par un admin", async () => {
    // alors
    await assertFails(setDoc(doc(adminA(), "ci_products/auto"), { name: "Modifié" }));
  });

  it("doit refuser la lecture et l'écriture d'assureurs ou de produits propres au cabinet, qui n'a plus de catalogue à lui", async () => {
    // alors
    for (const collection of ["ci_insurers", "ci_products"]) {
      await assertFails(getDoc(doc(adminA(), `ci_cabinets/A/${collection}/x`)));
      await assertFails(setDoc(doc(adminA(), `ci_cabinets/A/${collection}/x`), { name: "Ajouté" }));
    }
  });
});

describe("Offres", () => {
  describe("étant donné l'offre Essentiel au catalogue", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), "ci_plans/essentiel"), {
          name: "Essentiel",
          limits: { maxUtilisateurs: 3, resetsAppareilParMois: 2 },
        });
      });
    });

    it("doit laisser un utilisateur connecté la lire", async () => {
      // alors
      await assertSucceeds(getDoc(doc(courtierA(), "ci_plans/essentiel")));
    });

    it("doit refuser sa modification depuis le client, même par un admin", async () => {
      // alors
      await assertFails(setDoc(doc(adminA(), "ci_plans/essentiel"), { limits: { maxUtilisateurs: 99 } }));
    });
  });
});

describe("Journal d'audit", () => {
  describe("étant donné une connexion inscrite au journal du cabinet A", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), "ci_cabinets/A/ci_auditLog/l1"), {
          type: "connexion",
          uid: "courtier-a",
          by: "courtier-a",
        });
      });
    });

    it("doit laisser l'admin du cabinet la lire", async () => {
      // alors
      await assertSucceeds(getDoc(doc(adminA(), "ci_cabinets/A/ci_auditLog/l1")));
    });

    it("doit en refuser la lecture au courtier et à un autre cabinet", async () => {
      // alors
      await assertFails(getDoc(doc(courtierA(), "ci_cabinets/A/ci_auditLog/l1")));
      await assertFails(getDoc(doc(adminB(), "ci_cabinets/A/ci_auditLog/l1")));
    });

    it("doit refuser tout ajout, modification ou suppression depuis le client, même par un admin", async () => {
      // alors
      await assertFails(setDoc(doc(adminA(), "ci_cabinets/A/ci_auditLog/l2"), { type: "connexion" }));
      await assertFails(updateDoc(doc(adminA(), "ci_cabinets/A/ci_auditLog/l1"), { type: "autre" }));
      await assertFails(deleteDoc(doc(adminA(), "ci_cabinets/A/ci_auditLog/l1")));
    });
  });
});

describe("Conversations du chat", () => {
  const CHATS = "ci_cabinets/A/ci_members/courtier-a/ci_chats";

  describe("étant donné une conversation du courtier du cabinet A", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), `${CHATS}/c1`), { title: "assurance auto pour Hugo Petit" });
        await setDoc(doc(context.firestore(), `${CHATS}/c1/ci_messages/m1`), { role: "courtier", text: "Bonjour" });
      });
    });

    it("doit laisser ce courtier lire ses conversations et leurs messages", async () => {
      // alors
      await assertSucceeds(getDocs(collection(courtierA(), CHATS)));
      await assertSucceeds(getDocs(collection(courtierA(), `${CHATS}/c1/ci_messages`)));
    });

    it("doit en refuser la lecture à l'admin du cabinet, à un autre cabinet et à un visiteur", async () => {
      // alors
      for (const other of [adminA(), adminB(), anonymous()]) {
        await assertFails(getDocs(collection(other, CHATS)));
        await assertFails(getDoc(doc(other, `${CHATS}/c1`)));
        await assertFails(getDoc(doc(other, `${CHATS}/c1/ci_messages/m1`)));
      }
    });

    it("doit en refuser la lecture depuis un autre appareil que celui de la session", async () => {
      // alors
      await assertFails(getDoc(doc(as("courtier-a", OTHER_DEVICE_AUTH_TIME), `${CHATS}/c1`)));
    });

    it("doit refuser toute écriture depuis le client, même à ce courtier", async () => {
      // alors
      await assertFails(setDoc(doc(courtierA(), `${CHATS}/c2`), { title: "Autre" }));
      await assertFails(updateDoc(doc(courtierA(), `${CHATS}/c1/ci_messages/m1`), { text: "Modifié" }));
      await assertFails(deleteDoc(doc(courtierA(), `${CHATS}/c1`)));
    });
  });
});

describe("Cabinet au-delà de sa limite après une baisse d’offre", () => {
  const setGrace = delta =>
    env.withSecurityRulesDisabled(async context => {
      await updateDoc(doc(context.firestore(), "ci_cabinets/A"), {
        graceEndsAt: Timestamp.fromMillis(Date.now() + delta),
      });
    });

  it("doit garder l'accès de tous les membres pendant le délai de grâce", async () => {
    // étant donné
    await setGrace(7 * 24 * 3600 * 1000);

    // alors
    await assertSucceeds(getDoc(doc(adminA(), "ci_cabinets/A/ci_dossiers/d1")));
    await assertSucceeds(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1")));
  });

  describe("étant donné un délai de grâce écoulé", () => {
    beforeEach(async () => {
      await setGrace(-1000);
    });

    it("doit garder l'accès de l'admin", async () => {
      // alors
      await assertSucceeds(getDoc(doc(adminA(), "ci_cabinets/A/ci_dossiers/d1")));
    });

    it("doit retirer l'accès du courtier", async () => {
      // alors
      await assertFails(getDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1")));
      await assertFails(setDoc(doc(courtierA(), "ci_cabinets/A/ci_dossiers/d2"), { status: "brouillon" }));
    });

    it("doit garder l'accès des autres cabinets", async () => {
      // alors
      await assertSucceeds(getDoc(doc(adminB(), "ci_cabinets/B/ci_dossiers/d1")));
    });
  });
});

describe("Dossiers : écritures réservées aux functions", () => {
  it("doit laisser un courtier modifier les champs libres du dossier", async () => {
    // étant donné
    const dossier = doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1");

    // alors
    await assertSucceeds(updateDoc(dossier, { updatedAt: new Date() }));
  });

  it("doit refuser qu'un courtier modifie le statut, les données, le besoin, la référence, l'assignation ou un champ inconnu du dossier", async () => {
    // étant donné
    const dossier = doc(courtierA(), "ci_cabinets/A/ci_dossiers/d1");

    // alors
    for (const forbidden of [
      { status: "complet" },
      { data: { "client.firstName": "X" } },
      { reference: "2026-000001" },
      { completeness: { ok: true, missing: [] } },
      { assignedTo: "courtier-a" },
      { draft: { sectionIndex: 3 } },
      { needAnalysis: { coverageLevel: "tous_risques", validatedAt: null } },
      { decision: { insurerId: "assureur-a" } },
      { proposal: null },
      { outcome: { result: "souscrit" } },
      { questionnaireSnapshot: [] },
      { champInconnu: "x" },
    ]) {
      await assertFails(updateDoc(dossier, forbidden));
    }
  });

  it("doit refuser la suppression d'un dossier, même par un admin", async () => {
    // alors
    await assertFails(deleteDoc(doc(adminA(), "ci_cabinets/A/ci_dossiers/d1")));
  });
});

describe("Assurés : contrôles des écritures du client", () => {
  const valid = (uid = "courtier-a") => ({
    type: "pro",
    civilite: null,
    firstName: "Jeanne",
    lastName: "Martin",
    companyName: "Martin SARL",
    siret: "12345678901234",
    birthDate: null,
    email: "jeanne@martin.fr",
    phone: "06 12 34 56 78",
    address: { street: "1 rue de la Paix", postalCode: "75002", city: "Paris", country: "FR" },
    createdBy: uid,
    createdAt: serverTimestamp(),
  });
  const assure = (db, cabinet = "A") => doc(db, `ci_cabinets/${cabinet}/ci_assures/as1`);

  /** Modification par un courtier du cabinet, datée comme le fait l'app. */
  const modifier = patch => updateDoc(assure(courtierA()), { ...patch, updatedAt: serverTimestamp() });

  // La création passe par la function assures-creer : l'assuré est posé en contournant les règles.
  const seed = (data = valid()) => env.withSecurityRulesDisabled(ctx => setDoc(assure(ctx.firestore()), data));

  it("doit refuser la création directe d'un assuré, même par un admin (function assures-creer)", async () => {
    // alors
    await assertFails(setDoc(assure(courtierA()), valid()));
    await assertFails(setDoc(assure(adminA()), valid("admin-a")));
  });

  it("doit refuser qu'un autre cabinet crée un assuré", async () => {
    // alors
    await assertFails(setDoc(assure(adminB(), "A"), valid("admin-b")));
  });

  // SIRET et email ne se modifient pas ici : leur format se vérifie sur une fiche qui en contient déjà un mauvais.
  for (const [cas, wrong] of [
    ["un SIRET mal formé", { siret: "1234" }],
    ["un email mal formé", { email: "pas-un-email" }],
    ["un email de plus de 254 caractères", { email: `${"x".repeat(250)}@a.fr` }],
  ]) {
    it(`doit refuser toute modification d'une fiche qui contient ${cas}`, async () => {
      // étant donné
      await seed({ ...valid(), ...wrong });

      // alors
      await assertFails(modifier({ phone: "0700000000" }));
    });
  }

  it("doit refuser un type inconnu, mais pas le passage en particulier, quand le client n'a pas de SIRET", async () => {
    // étant donné
    await seed({ ...valid(), siret: null });

    // alors
    await assertFails(modifier({ type: "entreprise" }));
    await assertSucceeds(modifier({ type: "particulier" }));
  });

  describe("étant donné un assuré enregistré dans le cabinet A", () => {
    beforeEach(async () => {
      await seed();
    });

    it("doit laisser un membre le lire et le modifier", async () => {
      // alors
      await assertSucceeds(getDoc(assure(adminA())));
      await assertSucceeds(updateDoc(assure(courtierA()), { phone: "0700000000", updatedAt: serverTimestamp() }));
    });

    it("doit refuser une modification de son auteur ou de sa date de création", async () => {
      // alors
      await assertFails(updateDoc(assure(courtierA()), { createdBy: "admin-a", updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(assure(courtierA()), { createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
    });

    it("doit laisser modifier tous les champs de la fiche, hors SIRET et email, avec des valeurs valides", async () => {
      // alors
      await assertSucceeds(modifier({ civilite: "Mme", firstName: "x".repeat(100), lastName: "y".repeat(100) }));
      await assertSucceeds(modifier({ companyName: "z".repeat(200), birthDate: "1985-10-16", phone: "0".repeat(30) }));
      await assertSucceeds(
        modifier({
          address: { street: "r".repeat(200), postalCode: "13010", city: "v".repeat(100), country: "FR" },
        }),
      );
      await assertSucceeds(
        modifier({ civilite: null, companyName: null, birthDate: null, phone: null, address: null }),
      );
    });

    // Chaque refus ne change qu'un champ : la même écriture passe avec une valeur valide (test précédent).
    for (const [cas, patch] of [
      ["un champ inconnu", { role: "admin" }],
      ["la perte du nom", { lastName: deleteField() }],
      ["le passage en particulier d'un client qui a un SIRET", { type: "particulier" }],
      ["une civilité inconnue", { civilite: "Dr" }],
      ["un prénom qui n'est pas un texte", { firstName: 12 }],
      ["un prénom de plus de 100 caractères", { firstName: "x".repeat(101) }],
      ["un nom qui n'est pas un texte", { lastName: 12 }],
      ["un nom de plus de 100 caractères", { lastName: "x".repeat(101) }],
      ["une fiche sans prénom, ni nom, ni société", { firstName: "", lastName: "", companyName: null }],
      ["une société de plus de 200 caractères", { companyName: "x".repeat(201) }],
      ["une date de naissance mal formée", { birthDate: "16/10/1985" }],
      ["un téléphone de plus de 30 caractères", { phone: "0".repeat(31) }],
      ["une adresse qui n'est pas un objet", { address: "1 rue de la Paix" }],
      ["un champ inconnu dans l'adresse", { address: { city: "Paris", etage: "3" } }],
      ["une rue de plus de 200 caractères", { address: { street: "x".repeat(201) } }],
      ["un code postal mal formé", { address: { postalCode: "7500" } }],
      ["une ville de plus de 100 caractères", { address: { city: "x".repeat(101) } }],
      ["un pays de plus de 2 caractères", { address: { country: "FRA" } }],
    ]) {
      it(`doit refuser ${cas}`, async () => {
        // alors
        await assertFails(modifier(patch));
      });
    }

    it("doit refuser une modification sans la date de la requête", async () => {
      // alors
      await assertFails(updateDoc(assure(courtierA()), { phone: "0700000000" }));
      await assertFails(updateDoc(assure(courtierA()), { phone: "0700000000", updatedAt: Timestamp.fromMillis(0) }));
    });

    it("doit refuser sa suppression, même par un admin", async () => {
      // alors
      await assertFails(deleteDoc(assure(adminA())));
    });

    it("doit refuser un changement de SIRET ou d'email, réservé à la function assures-modifier (doublon bloquant), mais pas de téléphone", async () => {
      // alors
      await assertFails(updateDoc(assure(courtierA()), { siret: "99998888777766", updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(assure(adminA()), { email: "autre@exemple.fr", updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(assure(adminA()), { email: null, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(assure(courtierA()), { phone: "0600000000", updatedAt: serverTimestamp() }));
    });

    it("doit refuser qu'un autre cabinet le lise ou le modifie", async () => {
      // alors
      await assertFails(getDoc(assure(adminB(), "A")));
      await assertFails(updateDoc(assure(adminB(), "A"), { phone: "0700000000", updatedAt: serverTimestamp() }));
    });
  });
});
