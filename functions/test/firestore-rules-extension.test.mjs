// Règles Firestore de l'extension Chrome : session propre (liée à celle de l'app), écriture limitée au statut des jobs,
// aux offres automatiques et à formMemories, perte d'accès dès que la session de l'app est coupée.
// Lancer avec : npm run test (avec les autres tests de règles)
import { after, before, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collectionGroup,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const rulesPath = process.env.RULES_PATH
  ? path.resolve(process.env.RULES_PATH)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../firestore.rules");
let env;

/** L'app et l'extension d'un même courtier ont chacune leur connexion : deux auth_time différents. */
const APP_AUTH_TIME = 1_790_000_001;
const EXT_AUTH_TIME = 1_790_000_500;

const claims = (cabinet, role, authTime) => ({ ci_cabinet_id: cabinet, ci_role: role, auth_time: authTime });
const ext = (uid = "courtier-a", cabinet = "A", role = "courtier", authTime = EXT_AUTH_TIME) =>
  env.authenticatedContext(uid, claims(cabinet, role, authTime)).firestore();
const app = (uid = "courtier-a", cabinet = "A", role = "courtier") =>
  env.authenticatedContext(uid, claims(cabinet, role, APP_AUTH_TIME)).firestore();

const JOB = "/ci_cabinets/A/ci_dossiers/d1/ci_quoteJobs/assureur-a";
const OTHER_JOB = "/ci_cabinets/A/ci_dossiers/d1/ci_quoteJobs/assureur-b";
const OFFER = "/ci_cabinets/A/ci_dossiers/d1/ci_offers/assureur-a";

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
    await setDoc(doc(db, "ci_cabinets/A"), { name: "A", active: true });
    await setDoc(doc(db, "ci_cabinets/B"), { name: "B", active: true });
    const session = {
      id: "appareil",
      authTime: APP_AUTH_TIME,
      lastSeen: Timestamp.now(),
      extensionAuthTime: EXT_AUTH_TIME,
    };
    await setDoc(doc(db, "ci_cabinets/A/ci_members/courtier-a"), { role: "courtier", status: "active", session });
    await setDoc(doc(db, "ci_cabinets/A/ci_members/admin-a"), {
      role: "admin",
      status: "active",
      session: { ...session, authTime: APP_AUTH_TIME + 1, extensionAuthTime: EXT_AUTH_TIME + 1 },
    });
    await setDoc(doc(db, "ci_cabinets/B/ci_members/courtier-b"), { role: "courtier", status: "active", session });
    await setDoc(doc(db, "ci_cabinets/A/ci_dossiers/d1"), {
      status: "tarification",
      data: { "client.lastName": "Dupont" },
    });
    await setDoc(doc(db, JOB), {
      ownerUid: "courtier-a",
      status: "requested",
      quoteData: { "client.lastName": "Dupont" },
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, OTHER_JOB), {
      ownerUid: "admin-a",
      status: "requested",
      quoteData: {},
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, "ci_cabinets/A/ci_assures/a1"), { firstName: "Jean" });
    await setDoc(doc(db, "ci_insurers/assureur-a"), { name: "Assureur A" });
    await setDoc(doc(db, "ci_products/auto"), { name: "Auto" });
    await setDoc(doc(db, "ci_formMemories/m1"), {
      origin: "extranet.assureur-a.fr",
      formFingerprint: "f",
      version: 1,
      fields: [],
      hits: 0,
    });
  });
});

after(async () => {
  await env.cleanup();
});

describe("Extension : ce qu'elle voit", () => {
  it("doit lire ses propres jobs", async () => {
    // alors
    await assertSucceeds(getDoc(doc(ext(), JOB)));
  });

  it("doit ne pas lire les jobs des collègues", async () => {
    // alors
    await assertFails(getDoc(doc(ext(), OTHER_JOB)));
  });

  it("doit retrouver « mes jobs » avec la requête du side panel", async () => {
    // alors
    await assertSucceeds(getDocs(query(collectionGroup(ext(), "ci_quoteJobs"), where("ownerUid", "==", "courtier-a"))));
  });

  it("doit ne pas lister les jobs des autres, ni tous les jobs sans filtre", async () => {
    // alors
    await assertFails(getDocs(query(collectionGroup(ext(), "ci_quoteJobs"), where("ownerUid", "==", "admin-a"))));
    await assertFails(getDocs(collectionGroup(ext(), "ci_quoteJobs")));
  });

  it("doit n'accéder ni aux dossiers, ni aux assurés, ni au cabinet, ni à la fiche d'un collègue", async () => {
    // alors
    await assertFails(getDoc(doc(ext(), "ci_cabinets/A/ci_dossiers/d1")));
    await assertFails(getDoc(doc(ext(), "ci_cabinets/A/ci_assures/a1")));
    await assertFails(getDoc(doc(ext(), "ci_cabinets/A")));
    await assertFails(getDoc(doc(ext(), "ci_cabinets/A/ci_members/admin-a")));
  });

  // Selon le fichier de règles, la fiche reste lisible après la perte de session (l'app s'en sert pour détecter une déconnexion) :
  // l'extension compare donc elle-même extensionAuthTime à son jeton, et traite aussi un refus comme une session perdue.
  it("doit relire sa propre fiche de membre (pour savoir si sa session est ouverte)", async () => {
    // alors
    await assertSucceeds(getDoc(doc(ext(), "ci_cabinets/A/ci_members/courtier-a")));
  });

  it("doit lire le catalogue et la mémoire des formulaires", async () => {
    // alors
    await assertSucceeds(getDoc(doc(ext(), "ci_insurers/assureur-a")));
    await assertSucceeds(getDoc(doc(ext(), "ci_products/auto")));
    await assertSucceeds(getDoc(doc(ext(), "ci_formMemories/m1")));
  });

  it("doit ne pas accéder aux jobs d'un cabinet qui n'est pas celui de son jeton", async () => {
    // alors
    await assertFails(getDoc(doc(ext("courtier-a", "B"), JOB)));
  });
});

describe("Extension : ce qu'elle écrit", () => {
  it("doit faire avancer le statut et la progression de son job, jusqu'à un échec qu'elle ne peut plus changer", async () => {
    // quand
    const analyse = updateDoc(doc(ext(), JOB), {
      status: "analyzing",
      currentStep: 1,
      totalSteps: 5,
      updatedAt: Timestamp.now(),
    });

    // alors
    await assertSucceeds(analyse);

    // quand
    const infosManquantes = updateDoc(doc(ext(), JOB), {
      status: "needs_info",
      missingFields: [{ canonicalPath: "vehicle.brand", label: "Marque", type: "text" }],
    });

    // alors
    await assertSucceeds(infosManquantes);

    // quand
    const echec = updateDoc(doc(ext(), JOB), { status: "failed", error: "Page introuvable", attempts: 2 });

    // alors
    await assertSucceeds(echec);
    // 'failed' et 'captured' sont terminaux pour l'extension : seule la function tarification-lancer relance un job.
    await assertFails(updateDoc(doc(ext(), JOB), { status: "captured" }));
  });

  it("doit ne modifier ni les données à remplir, ni le propriétaire de son job", async () => {
    // alors
    await assertFails(updateDoc(doc(ext(), JOB), { status: "filling", quoteData: { "client.lastName": "Autre" } }));
    await assertFails(updateDoc(doc(ext(), JOB), { status: "filling", ownerUid: "admin-a" }));
  });

  it("doit ne pas modifier le job d'un collègue", async () => {
    // alors
    await assertFails(updateDoc(doc(ext(), OTHER_JOB), { status: "filling" }));
  });

  it("doit ne pas relancer un job", async () => {
    // alors
    await assertFails(updateDoc(doc(ext(), JOB), { status: "requested" }));
  });

  it("doit ne pas poser de statut inconnu", async () => {
    // alors
    await assertFails(updateDoc(doc(ext(), JOB), { status: "valide" }));
  });

  it("doit ne pas créer de job", async () => {
    // alors
    await assertFails(
      setDoc(doc(ext(), "/ci_cabinets/A/ci_dossiers/d1/ci_quoteJobs/assureur-c"), {
        ownerUid: "courtier-a",
        status: "analyzing",
      }),
    );
  });

  /** Offre telle que l'extension l'écrit après confirmation du courtier (E10-3). */
  const autoOffer = overrides => ({
    quoteNumber: "DEV-42",
    premiumAnnual: 842,
    premiumMonthly: null,
    deductibles: { general: 300 },
    guarantees: [{ code: null, label: "Vol", included: true, limit: 15000, deductible: 300 }],
    exclusions: ["Alcool"],
    source: "auto",
    capturedAt: serverTimestamp(),
    ...overrides,
  });

  it("doit enregistrer une offre automatique pour son job", async () => {
    // alors
    await assertSucceeds(setDoc(doc(ext(), OFFER), autoOffer()));
  });

  it("doit ne pas réécrire son offre avec un score, des écarts ou une source manuelle", async () => {
    // étant donné
    await assertSucceeds(setDoc(doc(ext(), OFFER), autoOffer()));

    // alors
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ score: 99 })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ gaps: [] })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ source: "manual" })));
  });

  it("doit n'écrire d'offre que pendant la tarification, hors corbeille, et jamais par-dessus une offre manuelle", async () => {
    // étant donné
    const dossier = path =>
      env.withSecurityRulesDisabled(async context =>
        updateDoc(doc(context.firestore(), "ci_cabinets/A/ci_dossiers/d1"), path),
      );

    // quand
    await dossier({ status: "comparaison" });

    // alors
    await assertSucceeds(setDoc(doc(ext(), OFFER), autoOffer()));

    // quand
    await dossier({ status: "decision" });

    // alors
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer()));

    // quand
    await dossier({ status: "tarification", deletedAt: Timestamp.now() });

    // alors
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer()));

    // quand
    await dossier({ deletedAt: deleteField() });
    await env.withSecurityRulesDisabled(async context =>
      setDoc(doc(context.firestore(), OFFER), { source: "manual", premiumAnnual: 900 }),
    );

    // alors
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer()));
  });

  describe("étant donné un job annulé", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context =>
        updateDoc(doc(context.firestore(), JOB), { status: "cancelled" }),
      );
    });

    it("doit ne pas le reprendre", async () => {
      // alors
      await assertFails(updateDoc(doc(ext(), JOB), { status: "filling" }));
    });

    it("doit ne plus y enregistrer d'offre", async () => {
      // alors
      await assertFails(setDoc(doc(ext(), OFFER), autoOffer()));
    });
  });

  describe("étant donné une mémoire de formulaires dans chaque cabinet", () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), "ci_cabinets/A/ci_formMemories/m1"), { fields: [] });
        await setDoc(doc(context.firestore(), "ci_cabinets/B/ci_formMemories/m1"), { fields: [] });
      });
    });

    it("doit lire celle de son cabinet", async () => {
      // alors
      await assertSucceeds(getDoc(doc(ext(), "ci_cabinets/A/ci_formMemories/m1")));
    });

    it("doit ne pas lire celle d'un autre cabinet", async () => {
      // alors
      await assertFails(getDoc(doc(ext(), "ci_cabinets/B/ci_formMemories/m1")));
    });

    it("doit ne pas la laisser lire à la connexion de l'app", async () => {
      // alors
      await assertFails(getDoc(doc(app(), "ci_cabinets/A/ci_formMemories/m1")));
    });

    it("doit ne pas y écrire", async () => {
      // alors
      await assertFails(setDoc(doc(ext(), "ci_cabinets/A/ci_formMemories/m2"), { fields: [] }));
    });
  });

  it("doit ne pas lire les candidats à la mémoire des formulaires", async () => {
    // alors
    await assertFails(getDoc(doc(ext(), "ci_formMemoryCandidates/m1")));
  });

  it("doit ne pas enregistrer une offre sans prime, mal typée, ou à la date fournie par le client", async () => {
    // alors
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ premiumAnnual: null })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ premiumAnnual: "842 €" })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ premiumAnnual: -1 })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ guarantees: "Vol" })));
    await assertFails(setDoc(doc(ext(), OFFER), autoOffer({ capturedAt: Timestamp.now() })));
  });

  it("doit confirmer la capture : offre et job « captured » en une seule écriture", async () => {
    // quand
    const db = ext();
    const batch = writeBatch(db);
    batch.set(doc(db, OFFER), autoOffer({ premiumAnnual: null, premiumMonthly: 61.2 }));
    batch.update(doc(db, JOB), { status: "captured", missingFields: [], error: null, updatedAt: serverTimestamp() });

    // alors
    await assertSucceeds(batch.commit());
  });

  it("doit ne pas écrire d'offre pour le job d'un collègue", async () => {
    // alors
    await assertFails(setDoc(doc(ext(), "/ci_cabinets/A/ci_dossiers/d1/ci_offers/assureur-b"), autoOffer()));
  });

  it("doit ne pas supprimer une offre", async () => {
    // étant donné
    await env.withSecurityRulesDisabled(async context => setDoc(doc(context.firestore(), OFFER), { source: "auto" }));

    // alors
    await assertFails(
      env
        .authenticatedContext("courtier-a", claims("A", "courtier", EXT_AUTH_TIME))
        .firestore()
        .doc(OFFER)
        .delete(),
    );
  });

  const report = overrides => ({
    insurerId: "assureur-a",
    origin: "https://extranet.assureur-a.fr",
    step: "extract",
    issue: "premium_not_found",
    at: serverTimestamp(),
    ...overrides,
  });

  it("doit signaler un problème (extensionReports) par un code, sans pouvoir le relire", async () => {
    // quand
    const signalement = setDoc(doc(ext(), "ci_extensionReports/r1"), report());

    // alors
    await assertSucceeds(signalement);
    await assertFails(getDoc(doc(ext(), "ci_extensionReports/r1")));
  });

  it("doit signaler les codes du remplissage (analyse, mapping, remplissage)", async () => {
    // alors
    await assertSucceeds(setDoc(doc(ext(), "ci_extensionReports/f1"), report({ step: "analyze", issue: "no_fields" })));
    await assertSucceeds(
      setDoc(doc(ext(), "ci_extensionReports/f2"), report({ step: "mapping", issue: "no_field_mapped" })),
    );
    await assertSucceeds(setDoc(doc(ext(), "ci_extensionReports/f3"), report({ step: "fill", issue: "fill_failed" })));
  });

  it("doit ne pas signaler un problème de remplissage par un texte libre", async () => {
    // alors
    await assertFails(
      setDoc(doc(ext(), "ci_extensionReports/f4"), report({ step: "fill", issue: "champ nom refusé" })),
    );
  });

  it("doit ne mettre aucune donnée client dans un signalement : ni champ en plus, ni texte libre, ni URL complète", async () => {
    // alors
    await assertFails(setDoc(doc(ext(), "ci_extensionReports/r2"), report({ clientName: "Dupont" })));
    await assertFails(
      setDoc(doc(ext(), "ci_extensionReports/r3"), report({ issue: "prime introuvable pour M. Dupont" })),
    );
    await assertFails(setDoc(doc(ext(), "ci_extensionReports/r4"), report({ step: "remplissage" })));
    await assertFails(
      setDoc(
        doc(ext(), "ci_extensionReports/r5"),
        report({ origin: "https://extranet.assureur-a.fr/devis?nom=Dupont" }),
      ),
    );
    await assertFails(setDoc(doc(ext(), "ci_extensionReports/r6"), report({ at: Timestamp.now() })));
  });

  it("doit ne jamais écrire dans la mémoire des formulaires : seules les functions memoires-* le font (structure validée)", async () => {
    // étant donné
    const memory = {
      origin: "https://extranet.assureur-a.fr",
      formFingerprint: "v1:00000000000000",
      version: 1,
      fields: [
        {
          fieldKey: "text:nom",
          label: "Nom",
          type: "text",
          order: 0,
          canonicalPath: "client.lastName",
          confidence: 0.9,
        },
      ],
      hits: 1,
    };

    // alors
    await assertFails(setDoc(doc(ext(), "ci_formMemories/m2"), memory));
    await assertFails(updateDoc(doc(ext(), "ci_formMemories/m1"), { hits: 99 }));
    await assertFails(
      setDoc(doc(ext(), "ci_formMemories/m3"), { ...memory, fields: [{ ...memory.fields[0], valeur: "Dupont" }] }),
    );
    await assertFails(setDoc(doc(app(), "ci_formMemories/m4"), memory));
  });

  it("doit ne pas écrire dans le catalogue", async () => {
    // alors
    await assertFails(setDoc(doc(ext(), "ci_insurers/assureur-a"), { name: "Piraté" }));
  });
});

describe("L'extension n'a pas les droits de l'app, et l'app n'a pas ceux de l'extension", () => {
  it("doit ne laisser ni lire ni écrire la mémoire des formulaires à la connexion de l'app (autre auth_time)", async () => {
    // alors
    await assertFails(getDoc(doc(app(), "ci_formMemories/m1")));
    await assertFails(
      setDoc(doc(app(), "ci_formMemories/m5"), { origin: "x", formFingerprint: "f", version: 1, fields: [], hits: 0 }),
    );
  });

  it("doit refuser un signalement envoyé par la connexion de l'app", async () => {
    // alors
    await assertFails(
      setDoc(doc(app(), "ci_extensionReports/r3"), {
        insurerId: "a",
        origin: "",
        step: "extract",
        issue: "premium_not_found",
        at: serverTimestamp(),
      }),
    );
  });

  it("doit refuser tout accès à un jeton qui n'est ni celui de l'app ni celui de l'extension", async () => {
    // étant donné
    const stranger = ext("courtier-a", "A", "courtier", 1_790_009_999);

    // alors
    await assertFails(getDoc(doc(stranger, JOB)));
    await assertFails(getDoc(doc(stranger, "ci_formMemories/m1")));
  });

  it("doit ouvrir les dossiers au jeton de l'app, mais pas à celui de l'extension", async () => {
    // alors
    await assertFails(getDoc(doc(ext(), "ci_cabinets/A/ci_dossiers/d1")));
    await assertSucceeds(getDoc(doc(app(), "ci_cabinets/A/ci_dossiers/d1")));
  });
});

describe("Perte d'accès dès que la session de l'app est coupée", () => {
  const revoke = change =>
    env.withSecurityRulesDisabled(async context =>
      updateDoc(doc(context.firestore(), "ci_cabinets/A/ci_members/courtier-a"), change),
    );

  it("doit retirer tout accès à l'extension quand l'app se déconnecte (session supprimée)", async () => {
    // quand
    await revoke({ session: deleteField() });

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
    await assertFails(updateDoc(doc(ext(), JOB), { status: "analyzing" }));
    await assertFails(getDocs(query(collectionGroup(ext(), "ci_quoteJobs"), where("ownerUid", "==", "courtier-a"))));
    await assertFails(setDoc(doc(ext(), OFFER), { source: "auto", premiumAnnual: 1, capturedAt: serverTimestamp() }));
    await assertFails(getDoc(doc(ext(), "ci_formMemories/m1")));
  });

  it("doit retirer l'accès à l'extension quand l'app se reconnecte (la session est remplacée, sans connexion d'extension)", async () => {
    // quand
    await revoke({ session: { id: "appareil", authTime: APP_AUTH_TIME + 100, lastSeen: Timestamp.now() } });

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
    await assertFails(updateDoc(doc(ext(), JOB), { status: "analyzing" }));
    await assertFails(getDoc(doc(ext(), "ci_formMemories/m1")));
  });

  it("doit garder l'accès de l'app quand l'extension se déconnecte d'elle-même (seule sa connexion est retirée)", async () => {
    // quand
    await revoke({ "session.extensionAuthTime": deleteField() });

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
    await assertSucceeds(getDoc(doc(app(), "ci_cabinets/A/ci_dossiers/d1")));
  });

  it("doit retirer l'accès à l'extension quand le membre est désactivé", async () => {
    // quand
    await revoke({ status: "disabled", session: deleteField() });

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
  });

  it("doit retirer l'accès à l'extension quand le cabinet est désactivé", async () => {
    // quand
    await env.withSecurityRulesDisabled(async context =>
      updateDoc(doc(context.firestore(), "ci_cabinets/A"), { active: false }),
    );

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
    await assertFails(getDoc(doc(ext(), "ci_formMemories/m1")));
  });

  it("doit couper l'extension d'un courtier, mais pas celle d'un admin, quand le cabinet dépasse sa limite après le délai de grâce", async () => {
    // quand
    await env.withSecurityRulesDisabled(async context =>
      updateDoc(doc(context.firestore(), "ci_cabinets/A"), { graceEndsAt: Timestamp.fromMillis(Date.now() - 1000) }),
    );

    // alors
    await assertFails(getDoc(doc(ext(), JOB)));
    await assertSucceeds(getDoc(doc(ext("admin-a", "A", "admin", EXT_AUTH_TIME + 1), OTHER_JOB)));
  });
});
