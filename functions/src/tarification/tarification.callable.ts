import * as admin from "firebase-admin";
import { DocumentSnapshot, FieldValue, Transaction } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { getActiveMembership, requireId } from "../core/auth.utils";
import { CALLABLE_OPTIONS } from "../core/config";
import { addEvent, cancelledJobUpdate, dossierSchema, loadProduct } from "../core/dossier.utils";
import { cabinetPath, documentsPath, dossierPath, offerPath, quoteJobPath, insurerPath } from "../core/firestore-paths";
import {
  ACTIVE_QUOTE_JOB_STATUSES,
  autoSubmitFor,
  buildJobQuoteData,
  canLaunchQuoteJob,
  computeCompleteness,
  enabledInsurersFor,
  isAnswered,
  isQuoteDocumentPath,
  missingFieldQuestion,
  normalizeManualOffer,
  PRICING_DOSSIER_STATUSES,
  questionFor,
  questionsOf,
  validateAnswer,
  validateManualOffer,
  type CanonicalData,
  type CanonicalValue,
  type DossierStatus,
  type ManualOfferInput,
  type MissingField,
  type QuoteJobStatus,
  supportsProduct,
} from "../shared/index.js";

const MAX_ANSWERS = 100;

/**
 * Le dossier peut-il être tarifé ? Il faut un besoin validé (statut « besoin validé » ou au-delà, jusqu'à la comparaison).
 * Renvoie le dossier lu dans la transaction.
 */
async function loadPricingDossier(tx: Transaction, cabinetId: string, dossierId: string): Promise<DocumentSnapshot> {
  const dossier = await tx.get(admin.firestore().doc(dossierPath(cabinetId, dossierId)));
  if (!dossier.exists) {
    throw new HttpsError("not-found", "Dossier introuvable.");
  }
  if (dossier.get("deletedAt")) {
    throw new HttpsError("failed-precondition", "Ce dossier est dans la corbeille : restaurez-le pour le modifier.", {
      reason: "dossier_deleted",
    });
  }
  const status = dossier.get("status") as DossierStatus;
  if (!PRICING_DOSSIER_STATUSES.includes(status) || !dossier.get("needAnalysis.validatedAt")) {
    throw new HttpsError("failed-precondition", "Validez la couverture souhaitée avant de lancer une tarification.", {
      reason: "need_not_validated",
    });
  }
  return dossier;
}

/** L'assureur existe et tarife le produit du dossier : suffit pour un devis saisi à la main (D-09). */
async function loadInsurerForProduct(
  tx: Transaction,
  insurerId: string,
  productId: string,
): Promise<DocumentSnapshot> {
  const insurer = await tx.get(admin.firestore().doc(insurerPath(insurerId)));
  if (!insurer.exists) {
    throw new HttpsError("not-found", "Assureur introuvable.");
  }
  const productsSupported = (insurer.get("productsSupported") as string[] | undefined) ?? [];
  if (!supportsProduct({ productsSupported }, productId)) throw insurerNotAvailable();
  return insurer;
}

const insurerNotAvailable = () =>
  new HttpsError("failed-precondition", "Cet assureur n'est pas disponible pour ce produit dans votre cabinet.", {
    reason: "insurer_not_available",
  });

/** Pour lancer l'extension, l'extranet doit aussi être coché par le cabinet pour ce produit ; aucun coché = aucun (D-09). */
async function loadPricingInsurer(
  tx: Transaction,
  cabinetId: string,
  insurerId: string,
  productId: string,
): Promise<{ insurer: DocumentSnapshot; cabinet: DocumentSnapshot }> {
  const [insurer, cabinet] = await Promise.all([
    loadInsurerForProduct(tx, insurerId, productId),
    tx.get(admin.firestore().doc(cabinetPath(cabinetId))),
  ]);
  const enabled = enabledInsurersFor(cabinet.data(), productId);
  if (!enabled.length) {
    throw new HttpsError(
      "failed-precondition",
      "Aucun extranet n'est coché pour ce produit. Un administrateur doit en cocher dans Paramètres avant de tarifer.",
      { reason: "no_insurer_enabled" },
    );
  }
  if (!enabled.includes(insurerId)) throw insurerNotAvailable();
  return { insurer, cabinet };
}

/** Premier passage en tarification : le dossier quitte « besoin validé ». */
function enterPricing(tx: Transaction, cabinetId: string, dossier: DocumentSnapshot, uid: string): DossierStatus {
  const from = dossier.get("status") as DossierStatus;
  if (from !== "besoin_valide") {
    // Relance ou autre assureur : le dossier reste en tarification, mais il a bougé. `updatedAt` à jour, il entre dans le
    // bilan de fiabilité de la période (fiabilite-extranets lit les dossiers modifiés depuis le début de la période).
    tx.update(dossier.ref, { updatedAt: FieldValue.serverTimestamp() });
    return from;
  }
  tx.update(dossier.ref, { status: "tarification", updatedAt: FieldValue.serverTimestamp() });
  addEvent(tx, cabinetId, dossier.id, uid, "status_changed", { from, to: "tarification", automatic: true });
  return "tarification";
}

/**
 * « Tarifer chez un assureur » : écrit le job `requested` avec les données du dossier (`quoteData`) ; l'extension du
 * courtier le prend en charge sur l'extranet. Relance aussi un job en échec (nouvelle tentative, données à jour).
 * Bloqué tant que le besoin n'est pas validé.
 */
export const lancer = onCall(CALLABLE_OPTIONS, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const dossierId = requireId(request.data?.dossierId, "dossier");
  const insurerId = requireId(request.data?.insurerId, "assureur");

  const db = admin.firestore();
  const jobRef = db.doc(quoteJobPath(cabinetId, dossierId, insurerId));

  return db.runTransaction(async tx => {
    const dossier = await loadPricingDossier(tx, cabinetId, dossierId);
    const { insurer, cabinet } = await loadPricingInsurer(tx, cabinetId, insurerId, dossier.get("productId"));
    const [job, offer] = await Promise.all([
      tx.get(jobRef),
      tx.get(db.doc(offerPath(cabinetId, dossierId, insurerId))),
    ]);
    const questionnaireSchema = await dossierSchema(tx, cabinetId, dossier);
    // Tarif obtenu mais périmé (données du dossier modifiées depuis) : il se relance.
    const staleCapture = job.get("status") === "captured" && offer.get("stale") === true;

    if (!staleCapture && !canLaunchQuoteJob(job.exists ? { status: job.get("status") as QuoteJobStatus } : null)) {
      throw new HttpsError(
        "failed-precondition",
        job.get("status") === "captured"
          ? "Le tarif de cet assureur est déjà obtenu."
          : "Une tarification est déjà en cours chez cet assureur.",
        { reason: job.get("status") === "captured" ? "already_captured" : "job_in_progress" },
      );
    }

    const attempts = ((job.get("attempts") as number | undefined) ?? 0) + 1;
    const status = enterPricing(tx, cabinetId, dossier, uid);
    tx.set(jobRef, {
      status: "requested",
      ownerUid: uid,
      quoteData: buildJobQuoteData(questionnaireSchema, dossier.get("data") as CanonicalData),
      // Chemins des questions du produit : l'extension sait ce que le dossier peut fournir (le reste est « manquant »).
      productPaths: [...new Set(questionsOf(questionnaireSchema).map(question => question.canonicalPath))],
      missingFields: [],
      currentStep: null,
      totalSteps: null,
      error: null,
      attempts,
      dossierReference: dossier.get("reference") ?? null,
      // Clic final automatique : autorisé par le catalogue (CGU) et activé par l'admin du cabinet, figé au lancement.
      autoSubmit: autoSubmitFor(
        { id: insurerId, autoSubmitAllowed: insurer.get("autoSubmitAllowed") === true },
        cabinet.get("autoSubmitInsurers") as string[] | undefined,
      ),
      requestedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    addEvent(tx, cabinetId, dossierId, uid, "pricing_requested", { insurerId, attempt: attempts });
    return { dossierStatus: status, attempts, extranetUrl: (insurer.get("extranetUrl") as string | undefined) ?? null };
  });
});

/**
 * Réponses du courtier aux champs que l'extranet demande et que le dossier ne renseigne pas (`needs_info`).
 * Elles sont enregistrées dans le dossier, puis `quoteData` est mis à jour : l'extension reprend le remplissage.
 */
export const completer = onCall(CALLABLE_OPTIONS, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const dossierId = requireId(request.data?.dossierId, "dossier");
  const insurerId = requireId(request.data?.insurerId, "assureur");
  const answers = request.data?.answers;
  if (
    typeof answers !== "object" ||
    answers === null ||
    Array.isArray(answers) ||
    Object.keys(answers).length > MAX_ANSWERS
  ) {
    throw new HttpsError("invalid-argument", "Réponses invalides.");
  }

  const db = admin.firestore();
  const jobRef = db.doc(quoteJobPath(cabinetId, dossierId, insurerId));

  return db.runTransaction(async tx => {
    const dossier = await loadPricingDossier(tx, cabinetId, dossierId);
    const job = await tx.get(jobRef);
    if (!job.exists || job.get("status") !== "needs_info") {
      throw new HttpsError("failed-precondition", "Cette tarification n'attend pas d'informations.", {
        reason: "not_waiting_info",
      });
    }
    const schema = await dossierSchema(tx, cabinetId, dossier);
    const offers = await tx.get(dossier.ref.collection("ci_offers"));

    // Seuls les champs demandés par l'extension sont acceptés, et tous doivent être renseignés.
    const fields = new Map(
      ((job.get("missingFields") as MissingField[] | undefined) ?? []).map(f => [f.canonicalPath as string, f]),
    );
    for (const [path, value] of Object.entries(answers as Record<string, unknown>)) {
      const field = fields.get(path);
      if (!field) {
        throw new HttpsError("invalid-argument", `Champ non demandé : ${path}`);
      }
      const problem = validateAnswer(questionFor(schema, path) ?? missingFieldQuestion(field), value);
      if (problem) {
        throw new HttpsError("invalid-argument", problem);
      }
    }
    const unanswered = [...fields.values()].filter(
      f => !isAnswered((answers as Record<string, CanonicalValue>)[f.canonicalPath]),
    );
    if (unanswered.length) {
      throw new HttpsError("invalid-argument", `Renseignez : ${unanswered.map(f => f.label).join(", ")}.`, {
        reason: "incomplete",
      });
    }

    const previous = dossier.get("data") as CanonicalData;
    const data = { ...previous, ...(answers as CanonicalData) };
    tx.update(dossier.ref, {
      data,
      completeness: computeCompleteness(schema, data),
      updatedAt: FieldValue.serverTimestamp(),
    });
    // Une réponse qui MODIFIE une donnée déjà connue rend périmés les tarifs déjà obtenus (calculés sur l'ancienne).
    const changed = Object.keys(answers).filter(
      path =>
        previous[path as keyof CanonicalData] !== undefined &&
        JSON.stringify(previous[path as keyof CanonicalData]) !==
          JSON.stringify((answers as Record<string, unknown>)[path]),
    );
    const stale = changed.length ? offers.docs.filter(offer => offer.get("stale") !== true) : [];
    for (const offer of stale) tx.update(offer.ref, { stale: true, staleSince: FieldValue.serverTimestamp() });
    if (stale.length)
      addEvent(tx, cabinetId, dossierId, uid, "offers_stale", { insurers: stale.map(o => o.id), fields: changed });
    // Un nouveau `quoteData` est le signal de reprise pour l'extension ; elle repose elle-même le statut du job.
    tx.update(jobRef, {
      quoteData: buildJobQuoteData(schema, data),
      missingFields: [],
      updatedAt: FieldValue.serverTimestamp(),
    });
    addEvent(tx, cabinetId, dossierId, uid, "pricing_completed", { insurerId, fields: Object.keys(answers) });
    return { success: true };
  });
});

/**
 * Saisie manuelle d'une offre (extension en échec, devis reçu autrement…), avec le devis joint s'il y en a un.
 * L'offre est marquée `source: manual` ; le job de l'assureur, s'il existe, passe en « tarif obtenu ».
 */
export const saisirOffre = onCall(CALLABLE_OPTIONS, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const dossierId = requireId(request.data?.dossierId, "dossier");
  const insurerId = requireId(request.data?.insurerId, "assureur");
  const received = request.data?.offer;
  const document = request.data?.document as { storagePath?: unknown; fileName?: unknown } | null | undefined;
  if (document != null && !isQuoteDocumentPath(document.storagePath, cabinetId, dossierId)) {
    throw new HttpsError("invalid-argument", "Devis joint invalide.");
  }
  const fileName = typeof document?.fileName === "string" ? document.fileName.slice(0, 200) : null;

  const db = admin.firestore();
  const jobRef = db.doc(quoteJobPath(cabinetId, dossierId, insurerId));
  const offerRef = db.doc(offerPath(cabinetId, dossierId, insurerId));

  return db.runTransaction(async tx => {
    const dossier = await loadPricingDossier(tx, cabinetId, dossierId);
    await loadInsurerForProduct(tx, insurerId, dossier.get("productId"));
    const [job, previous] = await Promise.all([tx.get(jobRef), tx.get(offerRef)]);
    const { guaranteeCatalog } = await loadProduct(tx, cabinetId, dossier.get("productId"));

    const problems = validateManualOffer(
      received,
      guaranteeCatalog.map(g => g.code),
    );
    if (problems.length) {
      throw new HttpsError("invalid-argument", problems.join(" "));
    }

    let documentId: string | null = null;
    if (document != null) {
      const documentRef = db.collection(documentsPath(cabinetId, dossierId)).doc();
      documentId = documentRef.id;
      tx.create(documentRef, {
        type: "devis",
        storagePath: document.storagePath,
        fileName,
        insurerId,
        ocrFields: [],
        status: "uploaded",
        uploadedBy: uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    const status = enterPricing(tx, cabinetId, dossier, uid);
    // Une nouvelle saisie remplace l'offre précédente ; le devis déjà joint est gardé si aucun nouveau n'est envoyé.
    tx.set(offerRef, {
      ...normalizeManualOffer(received as ManualOfferInput, guaranteeCatalog),
      source: "manual",
      gaps: [],
      score: null,
      enteredBy: uid,
      documentId: documentId ?? (previous.get("documentId") as string | undefined) ?? null,
      capturedAt: FieldValue.serverTimestamp(),
    });
    if (job.exists && job.get("status") !== "captured") {
      tx.update(jobRef, {
        status: "captured",
        missingFields: [],
        error: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    addEvent(tx, cabinetId, dossierId, uid, "offer_entered", {
      insurerId,
      replaced: previous.exists,
      withDocument: documentId !== null,
    });
    return { dossierStatus: status, documentId };
  });
});

/**
 * Annule une tarification bloquée (extension fermée, extranet en panne…) : le job passe en « annulé », l'extension
 * s'arrête, la relance reste possible. Tout membre du cabinet peut le faire (pas seulement le courtier du job).
 * Données : { dossierId, insurerId } → { status: "cancelled" }.
 */
export const annuler = onCall(CALLABLE_OPTIONS, async request => {
  const { cabinetId, uid } = await getActiveMembership(request);
  const dossierId = requireId(request.data?.dossierId, "dossier");
  const insurerId = requireId(request.data?.insurerId, "assureur");

  const db = admin.firestore();
  const jobRef = db.doc(quoteJobPath(cabinetId, dossierId, insurerId));
  return db.runTransaction(async tx => {
    const [dossier, job] = await Promise.all([tx.get(db.doc(dossierPath(cabinetId, dossierId))), tx.get(jobRef)]);
    if (!dossier.exists || !job.exists) {
      throw new HttpsError("not-found", "Tarification introuvable.");
    }
    if (!ACTIVE_QUOTE_JOB_STATUSES.includes(job.get("status") as QuoteJobStatus)) {
      throw new HttpsError("failed-precondition", "Cette tarification n'est pas en cours.", {
        reason: "job_not_active",
      });
    }
    tx.update(jobRef, cancelledJobUpdate("annule_par_courtier"));
    addEvent(tx, cabinetId, dossierId, uid, "pricing_cancelled", {
      insurerId,
      from: job.get("status"),
      owner: job.get("ownerUid") ?? null,
    });
    return { status: "cancelled" as QuoteJobStatus };
  });
});
