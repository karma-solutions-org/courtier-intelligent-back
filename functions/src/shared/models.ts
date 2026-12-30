// ⚠️ Copie générée par scripts/sync-shared.mjs — ne pas modifier ici.
import { CanonicalData, CanonicalPath } from './canonical-paths.js';
import { DossierStatus, InvitationStatus, MemberStatus, QuoteJobStatus, CabinetRole } from './statuses.js';
import type { DossierDocumentStatus, DossierDocumentType, OcrField } from './documents.js';
import type { CatalogEntryPath } from './extranet-profiles.js';

/**
 * Horodatage Firestore. Côté client et côté Admin SDK les classes diffèrent :
 * on ne garde que ce qui est commun.
 */
export interface TimestampLike {
  toMillis(): number;
}

// ── Cabinet ────────────────────────────────────────────────────────────────
export interface Cabinet {
  id: string;
  name: string;
  orias: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  logoPath?: string | null;
  active: boolean;
  /** Offre souscrite (`plans/{planId}`) : écrite uniquement côté serveur. */
  planId: string;
  /** Surcharge des limites de l'offre pour ce cabinet (ex. 6 sièges au lieu de 3). Serveur uniquement. */
  overrides?: Partial<PlanLimits> | null;
  /** Limites effectives = offre + surcharge (voir `computeEffectiveLimits`), recalculées à chaque changement. */
  limits: PlanLimits;
  /**
   * Présent quand le cabinet dépasse sa limite de sièges (baisse d'offre) : fin du délai de grâce,
   * après quoi seuls les admins accèdent au cabinet.
   */
  graceEndsAt?: TimestampLike | null;
  /** Réinitialisations d'appareil consommées durant le mois `month` (« AAAA-MM »). */
  deviceResets?: { month: string; count: number } | null;
  ownerUid: string;
  /** Extranets cochés pour chaque produit (D-09) : `{ auto: ['oyat'], habitation: [] }`. Se lit avec `enabledInsurersFor`. */
  insurersByProduct?: Record<string, string[]>;
  /** Ancienne liste unique : vaut comme choix pour l'Auto tant que le cabinet n'a pas de choix par produit pour l'Auto. */
  enabledInsurers?: string[];
  enabledProducts: string[];
  /** Assureurs pour lesquels l'extension clique elle-même sur « Obtenir mon tarif » (si le catalogue l'autorise). */
  autoSubmitInsurers?: string[];
  createdAt?: TimestampLike;
}

export interface Member {
  id: string; // uid
  email: string | null;
  displayName: string | null;
  role: CabinetRole;
  status: MemberStatus;
  /** Appareil lié au compte : lui seul peut se connecter, jusqu'à réinitialisation par un admin. */
  device?: BoundDevice | null;
  /**
   * Appareils liés en plus de `device`, quand l'offre en autorise plusieurs (`limits.maxAppareilsParUtilisateur`).
   * Absent avec l'appareil unique (cas par défaut) : `device` reste le premier appareil lié.
   */
  extraDevices?: BoundDevice[] | null;
  /** Session de l'appareil connecté : un seul appareil à la fois. */
  session?: Session | null;
  createdAt?: TimestampLike;
}

export interface BoundDevice {
  /** Identifiant généré par l'app et conservé dans IndexedDB. */
  id: string;
  /** Description lisible (ex. « Chrome · Windows »). */
  label: string | null;
  boundAt?: TimestampLike;
}

/** Session ouverte par `sessions-ouvrir`, dans `members/{uid}.session`. */
export interface Session {
  /** Identifiant de l'appareil (informatif). */
  id: string;
  /**
   * Heure de connexion (secondes) du token qui a ouvert la session : seul ce token est accepté
   * par les règles Firestore et les functions (un autre appareil a une autre valeur).
   */
  authTime: number;
  appareil: string | null;
  ouverteLe?: TimestampLike;
  /** Dernier signal de vie de l'appareil. */
  lastSeen?: TimestampLike;
  /**
   * Connexion de l'extension Chrome du même appareil : `auth_time` de SON jeton (posé par `sessions-ouvrirExtension`).
   * Il disparaît avec la session de l'app : fermée, remplacée ou membre désactivé, l'extension perd l'accès aussitôt.
   */
  extensionAuthTime?: number;
  extensionOpenedAt?: TimestampLike;
  /** Dernière émission d'un jeton de connexion automatique de l'extension (`sessions-emettreJetonExtension`) : limite la fréquence. */
  extensionTokenIssuedAt?: TimestampLike;
}

/** cabinets/{t}/auditLog/{id} : écrit uniquement par les Cloud Functions, lu par les admins. */
export type AuditLogType =
  | 'connexion'
  | 'connexion_refusee_appareil'
  | 'connexion_refusee_session_active'
  | 'appareil_lie'
  | 'extension_connexion'
  | 'extension_jeton_emis'
  | 'appareil_reinitialise'
  | 'reinitialisation_refusee_quota';

export interface AuditLogEntry {
  id: string;
  type: AuditLogType;
  /** Utilisateur concerné. */
  uid: string;
  /** Utilisateur à l'origine de l'action (admin pour une réinitialisation). */
  by: string;
  at?: TimestampLike;
  data?: Record<string, unknown>;
}

export interface Invitation {
  id: string;
  email: string;
  role: CabinetRole;
  status: InvitationStatus;
  invitedBy: string;
  expiresAt: TimestampLike;
}

// ── Offres ─────────────────────────────────────────────────────────────────
/** Limites d'un cabinet. */
export interface PlanLimits {
  /** Utilisateurs autorisés, admin compris. */
  maxUtilisateurs: number;
  /** Réinitialisations d'appareil autorisées par mois. */
  resetsAppareilParMois: number;
  /** Appels à l'IA (fonction `ia-proxy`, tous les utilisateurs du cabinet) autorisés par mois. */
  appelsIaParMois: number;
  /** Recherches de véhicule par plaque (function `vehicules-rechercher`, payantes chez le fournisseur) autorisées par mois. */
  appelsPlaqueParMois: number;
  /** Appareils liés autorisés par utilisateur (1 par défaut : appareil unique). */
  maxAppareilsParUtilisateur: number;
  /** Délai de grâce (jours) après une baisse d'offre, avant que le cabinet ne passe en accès admin seul. */
  delaiGraceJours: number;
}

/** plans/{planId} : catalogue des offres, publié par `seed-catalog`. */
export interface Plan {
  id: string;
  name: string;
  limits: PlanLimits;
}

// ── Catalogue ──────────────────────────────────────────────────────────────
export type QuestionType = 'text' | 'number' | 'date' | 'boolean' | 'choice';

export interface QuestionChoice {
  value: string;
  label: string;
}

export interface Question {
  canonicalPath: CanonicalPath;
  label: string;
  type: QuestionType;
  required: boolean;
  /**
   * Question du socle : posée pour tout dossier, quels que soient les extranets choisis (identité, véhicule, conducteur,
   * antécédents). Les autres questions du catalogue sont des compléments, posés seulement si un extranet choisi les
   * demande (voir schemaWithComplements).
   */
  core?: boolean;
  choices?: QuestionChoice[];
  /** Longueur maximale de la réponse imposée par l'extranet (champ texte ou nombre). */
  maxLength?: number;
  /** Affiché seulement si un autre champ a une valeur donnée. */
  visibleIf?: { path: CanonicalPath; equals: string | number | boolean };
  /** Demande un niveau de connaissance (connu / inconnu / déclaré inconnu). */
  withKnowledge?: boolean;
  /** Exigé par au moins un extranet : « le client ne sait pas » ne suffit pas, un chiffre est attendu. */
  mustBeKnown?: boolean;
  /** Question ajoutée automatiquement : l'extranet (et l'assureur) où le champ a été découvert. */
  discoveredOn?: DiscoverySource[];
  /**
   * Question découverte qui double une question du catalogue (même sens, autre forme) : elle n'est plus posée, la
   * réponse de `mergedInto` sert à remplir son champ (voir mergeDuplicateQuestions, buildJobQuoteData).
   */
  mergedInto?: CanonicalPath;
  /**
   * L'extranet n'accepte que sa propre liste (aucune de ses options ne correspondait à la réponse du dossier) : la
   * question n'est jamais fusionnée avec une question du catalogue d'une autre forme.
   */
  keepSeparate?: boolean;
}

/** Extranet où une question a été découverte, et ce qu'on sait de sa présence sur les derniers parcours. */
export interface DiscoverySource {
  insurerId: string | null;
  origin: string;
  fieldKey: string;
  /** Parcours menés jusqu'au tarif, d'affilée, sans ce champ. */
  missedRuns?: number;
  /** Le champ a disparu de l'extranet : la question n'est plus posée pour lui (elle revient s'il réapparaît). */
  absent?: boolean;
  /** Cet extranet exige la réponse : la question est obligatoire dans un dossier qui le vise (voir schemaForCabinet). */
  required?: boolean;
}

export interface QuestionnaireSection {
  title: string;
  questions: Question[];
  /** Section des questions ajoutées automatiquement depuis les extranets : conservée par seed-catalog. */
  discovered?: boolean;
  /**
   * Section « Informations complémentaires (facultatif) » : les compléments qu'aucun extranet choisi ne demande. Jamais
   * obligatoires ; affichée repliée. L'extension les demandera si un extranet en a finalement besoin.
   */
  optional?: boolean;
}

export type GuaranteeType = 'included' | 'limit' | 'deductible';

export interface Guarantee {
  code: string; // ex. "BDG"
  label: string; // ex. "Bris de glace"
  type: GuaranteeType;
}

export interface Product {
  id: string; // ex. "auto"
  name: string;
  active: boolean;
  questionnaireSchema: QuestionnaireSection[];
  /**
   * Questions de chaque extranet, apprises des parcours menés jusqu'au tarif (`champs-constater`) : assureur → chemins
   * canoniques remplis sur son formulaire. S'ajoute à `Insurer.questions` (voir schemaForInsurers).
   */
  insurerQuestions?: Record<string, string[]>;
  guaranteeCatalog: Guarantee[];
}

/** guaranteeSynonyms/{productId} : formulations d'un assureur → code du référentiel (ex. « vitrage » → BDG). */
export interface GuaranteeSynonyms {
  id: string; // productId
  synonyms: Record<string, string[]>; // code → formulations
}

export interface Insurer {
  id: string;
  name: string;
  logo?: string | null;
  extranetUrl: string;
  extranetDomains: string[];
  productsSupported: string[];
  /** Chemins d'accès communs au formulaire de devis, par produit (voir `CatalogEntryPath`). */
  entryPaths?: Record<string, CatalogEntryPath>;
  /**
   * Questions connues de l'extranet, par produit : chemins canoniques qu'il demande (ex. `vehicle.version` pour
   * « Désignation »). Sans liste pour le produit, l'assureur ne filtre rien (toutes les questions sont posées).
   */
  questions?: Record<string, string[]>;
  /**
   * Les CGU de l'extranet autorisent l'automatisation : un cabinet peut laisser l'extension cliquer elle-même sur le
   * bouton de calcul du tarif (« Obtenir mon tarif »). Absent : jamais, le courtier clique lui-même.
   */
  autoSubmitAllowed?: boolean;
}

// ── Assuré & dossier ───────────────────────────────────────────────────────
export interface Assure {
  id: string;
  type: 'particulier' | 'pro';
  civilite?: 'M.' | 'Mme' | null;
  /** Prénom et nom du contact (de l'assuré lui-même pour un particulier). */
  firstName: string;
  lastName: string;
  /** Raison sociale et SIRET (14 chiffres) : assuré professionnel. */
  companyName?: string | null;
  siret?: string | null;
  birthDate?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: { street?: string | null; postalCode?: string | null; city?: string | null; country?: string | null };
  createdBy: string;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  /** Corbeille (écrit par les functions corbeille-*) : présent tant que le client est supprimé. */
  deletedAt?: TimestampLike | null;
  deletedBy?: string | null;
}

export type CoverageLevel = 'tiers' | 'tiers_plus' | 'tous_risques';

export interface NeedAnalysis {
  coverageLevel: CoverageLevel | null;
  budgetMax: number | null;
  maxDeductible: number | null;
  mandatoryGuarantees: string[]; // codes du référentiel
  niceToHave: string[];
  notes: string | null;
  validatedAt?: TimestampLike | null;
}

export interface Dossier {
  id: string;
  reference: string | null; // ex. "2026-000123"
  assureId: string;
  productId: string;
  assignedTo: string;
  status: DossierStatus;
  data: CanonicalData;
  completeness: { ok: boolean; missing: CanonicalPath[] };
  needAnalysis: NeedAnalysis | null;
  decision: {
    insurerId: string;
    justification: string;
    decidedBy: string;
    decidedAt?: TimestampLike;
    /** Copies figées au moment du choix (l'offre ou le besoin peuvent changer ensuite). */
    offerSnapshot?: OfferSnapshot | null;
    needSnapshot?: NeedSnapshot | null;
  } | null;
  /** Proposition envoyée à l'assuré (écrite uniquement par `propositions-envoyer`). */
  proposal: DossierProposal | null;
  /** Issue de la proposition (écrite uniquement par `propositions-enregistrerReponse`). */
  outcome: DossierOutcome | null;
  /** Où le courtier s'est arrêté dans le questionnaire : la reprise du brouillon s'y replace exactement. */
  draft?: { sectionIndex: number } | null;
  /** Extranets choisis pour ce dossier (étape « Extranets ») : questionnaire et tarification. Absent ou vide : ceux du cabinet. */
  insurerIds?: string[];
  createdBy?: string;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  /**
   * Dossier précédent du client dont véhicule, conducteur et antécédents ont été repris à la création (écrit par
   * `dossiers-creer`), null sinon.
   */
  reusedFrom?: { dossierId: string; reference: string | null } | null;
  /**
   * Réponses reprises qui peuvent avoir changé (antécédents) : « à vérifier » jusqu'à ce que le courtier les modifie ou
   * les confirme (`dossiers-sauvegarder`, `verified`).
   */
  toVerify?: CanonicalPath[];
  /** Version du questionnaire du produit à la création (`questionnaireUpdatedAt` en ms, null si inconnue). */
  questionnaireVersion?: number | null;
  /**
   * Questionnaire figé à la validation de la couverture (écrit par `dossiers-validerBesoin`, effacé si la couverture
   * est rouverte) : les contrôles d'un dossier validé s'y réfèrent, une modification du produit ne le bloque pas.
   */
  questionnaireSnapshot?: QuestionnaireSection[] | null;
  /** Corbeille (écrit par les functions corbeille-*) : présent tant que le dossier est supprimé. */
  deletedAt?: TimestampLike | null;
  deletedBy?: string | null;
  /** Client avec lequel le dossier est parti dans la corbeille (il revient avec lui). */
  deletedWith?: string | null;
}

export interface DossierProposal {
  sentAt?: TimestampLike;
  sentTo: string;
  sentBy?: string;
  /** Copies figées de l'offre et du besoin envoyés (chaque envoi les remplace). */
  insurerId?: string;
  offerSnapshot?: OfferSnapshot | null;
  needSnapshot?: NeedSnapshot | null;
}

/** Copie figée d'une offre (décision, proposition). */
export interface OfferSnapshot {
  insurerId: string;
  insurerName: string | null;
  quoteNumber: string | null;
  premiumAnnual: number | null;
  premiumMonthly: number | null;
  deductibles: Record<string, number>;
  guarantees: OfferGuarantee[];
  exclusions: string[];
  gaps: OfferGap[];
  score: number | null;
  source: 'auto' | 'manual' | null;
}

/** Copie figée du besoin (couverture souhaitée), sans sa date de validation. */
export type NeedSnapshot = Omit<NeedAnalysis, 'validatedAt'>;

/** `sans_suite` : classé par `dossiers-classerSansSuite` (motif obligatoire), à n'importe quelle étape. */
export type DossierOutcomeResult = 'souscrit' | 'refuse' | 'sans_suite';

export interface DossierOutcome {
  result: DossierOutcomeResult;
  contractNumber?: string | null;
  /** Date d'effet du contrat (« AAAA-MM-JJ »). */
  effectiveDate?: string | null;
  /** Motif du classement sans suite. */
  motif?: string | null;
  decidedBy?: string;
  decidedAt?: TimestampLike;
}

/** Types d'événements de l'historique d'un dossier (cabinets/{t}/dossiers/{d}/events). */
export type DossierEventType =
  | 'created'
  | 'data_updated'
  | 'status_changed'
  | 'assigned'
  | 'need_updated'
  | 'note'
  | 'pricing_requested'
  | 'pricing_completed'
  | 'offer_entered'
  | 'decision_made'
  | 'proposal_sent'
  | 'outcome_recorded'
  | 'pricing_cancelled'
  | 'offers_stale'
  /** Assureurs ajoutés pendant la tarification (data : { insurers: ids ajoutés, questions: nombre de questions ajoutées }). */
  | 'insurers_added';

export interface DossierEvent {
  id: string;
  type: DossierEventType | string;
  by: string;
  at?: TimestampLike;
  data?: Record<string, unknown>;
}

// ── Tarification ───────────────────────────────────────────────────────────
export interface MissingField {
  canonicalPath: CanonicalPath;
  label: string;
  type: QuestionType;
  choices?: QuestionChoice[];
}

/** cabinets/{t}/dossiers/{d}/quoteJobs/{insurerId} */
export interface QuoteJob {
  id: string; // insurerId
  status: QuoteJobStatus;
  ownerUid: string;
  quoteData: CanonicalData;
  /** Chemins des questions du produit (écrits par `tarification-lancer`) : ce que le dossier peut fournir. */
  productPaths?: CanonicalPath[];
  missingFields: MissingField[];
  currentStep: number | null;
  totalSteps: number | null;
  error: string | null;
  attempts: number;
  /** Référence du dossier (copiée à la création du job) : affichée dans le side panel de l'extension. */
  dossierReference?: string | null;
  /**
   * Clic final automatique (écrit par `tarification-lancer` d'après le catalogue et le réglage du cabinet) : la dernière
   * étape remplie, l'extension clique elle-même sur le bouton de calcul du tarif. Absent : le courtier clique.
   */
  autoSubmit?: boolean;
  requestedAt?: TimestampLike;
  updatedAt?: TimestampLike;
}

export interface OfferGuarantee {
  code: string | null; // null si non reconnue dans le référentiel
  label: string;
  included: boolean;
  limit: number | null;
  deductible: number | null;
}

export type GapSeverity = 'warn' | 'ko';

export interface OfferGap {
  criterion: 'budget' | 'deductible' | 'mandatory_guarantee' | 'nice_to_have' | 'limit' | 'exclusion';
  severity: GapSeverity;
  message: string;
}

/** cabinets/{t}/dossiers/{d}/offers/{insurerId} */
export interface Offer {
  id: string; // insurerId
  quoteNumber: string | null;
  premiumAnnual: number | null;
  premiumMonthly: number | null;
  deductibles: Record<string, number>;
  guarantees: OfferGuarantee[];
  exclusions: string[];
  source: 'auto' | 'manual';
  gaps: OfferGap[];
  score: number | null;
  /** Saisie manuelle : courtier qui a saisi l'offre, et devis joint (`documents/{id}`). */
  enteredBy?: string | null;
  documentId?: string | null;
  capturedAt?: TimestampLike;
  /** Données du dossier modifiées après la capture (`tarification-completer`) : l'offre est à refaire. */
  stale?: boolean;
  staleSince?: TimestampLike | null;
  /**
   * Offre lue par l'extension (`source: 'auto'`) : `pending` tant que le courtier ne l'a pas vérifiée dans l'onglet
   * Tarification, `validated` ensuite. Absent : offre manuelle, ou capturée avant cette vérification (déjà confirmée).
   */
  review?: OfferReview | null;
  reviewedBy?: string | null;
  reviewedAt?: TimestampLike | null;
}

export type OfferReview = 'pending' | 'validated';

/**
 * cabinets/{t}/dossiers/{d}/documents/{id} : écrit par les functions (devis joint à une offre saisie à la main,
 * documents du dossier et leur lecture automatique : E12, voir documents.ts).
 */
export interface DossierDocument {
  id: string;
  type: 'devis' | DossierDocumentType;
  storagePath: string;
  fileName: string | null;
  insurerId?: string | null;
  contentType?: string | null;
  size?: number | null;
  /** Valeurs lues par l'IA, proposées au courtier (jamais appliquées sans lui). */
  ocrFields: OcrField[];
  status: DossierDocumentStatus;
  /** Lecture en échec : code de la raison (`ia_quota`, `ia_upstream`, `ia_unusable`…). */
  error?: string | null;
  uploadedBy: string;
  /** Pièce du client reprise dans le dossier (documents-reprendrePiecesClient) : id de la pièce d'origine. */
  sourceAssureDocumentId?: string;
  createdAt?: TimestampLike;
  analyzedAt?: TimestampLike;
}

// ── Signalements de l'extension (AUCUNE donnée client) ─────────────────────
/**
 * Étape où le problème est survenu : remplissage de l'extranet (analyse, mapping, remplissage),
 * puis capture du tarif (détection, lecture, confirmation, écriture).
 */
export const EXTENSION_REPORT_STEPS = ['analyze', 'mapping', 'fill', 'detect', 'extract', 'confirm', 'write'] as const;
export type ExtensionReportStep = (typeof EXTENSION_REPORT_STEPS)[number];

/** Codes fermés : un texte libre pourrait contenir une donnée client, un code jamais. */
export const EXTENSION_REPORT_ISSUES = [
  /** Page de résultat probable, mais aucune prime lue (ni dans le DOM ni par l'IA). */
  'premium_not_found',
  /** L'IA n'a pas répondu (panne, quota du cabinet). */
  'ai_unavailable',
  /** Réponse de l'IA inutilisable (pas de JSON, ou aucun montant présent sur la page). */
  'ai_unusable',
  /** Le courtier a refusé le tarif lu (montant faux, mauvaise page). */
  'capture_rejected',
  /** L'écriture de l'offre a échoué. */
  'offer_write_failed',
  // ── Remplissage de l'extranet ──
  /** Analyse : aucun champ de formulaire reconnu sur la première page du parcours. */
  'no_fields',
  /** Mapping : des champs, mais aucun n'a pu être associé à une donnée du dossier (synonymes, mémoire, IA). */
  'no_field_mapped',
  /** Mapping : la mémoire partagée a échoué sur ce formulaire et a été invalidée. */
  'memory_invalidated',
  /** Remplissage : au moins un champ n'a pas pu être rempli (élément introuvable, valeur refusée). */
  'fill_failed',
  /** Remplissage : l'avancement du job n'a pas pu être enregistré. */
  'job_update_failed',
  /** Étape remplie mais pas prête (champ obligatoire manquant ou en échec) : accompagné d'un `snapshot`. */
  'step_blocked',
  /** L'extension a cliqué sur « Suivant » et l'extranet a refusé l'étape : accompagné d'un `snapshot`. */
  'advance_refused',
] as const;
export type ExtensionReportIssue = (typeof EXTENSION_REPORT_ISSUES)[number];

/** État d'un champ dans l'étape bloquée. */
export const STEP_FIELD_STATUSES = ['filled', 'failed', 'missing', 'unmapped', 'not_filled'] as const;
export type StepFieldStatus = (typeof STEP_FIELD_STATUSES)[number];

/** Raison d'un échec de remplissage, en code fermé (le message du moteur peut contenir la valeur du dossier). */
export const FILL_FAILURE_CODES = ['no_option', 'rejected', 'bad_value', 'not_found', 'other'] as const;
export type FillFailureCode = (typeof FILL_FAILURE_CODES)[number];

/** Plafonds d'une photo d'étape (aussi vérifiés par les règles Firestore). */
export const STEP_SNAPSHOT_MAX_FIELDS = 80;
export const STEP_SNAPSHOT_MAX_BUTTONS = 30;
export const STEP_SNAPSHOT_MAX_OPTIONS = 12;

/** Un champ de l'étape bloquée : STRUCTURE seulement, jamais la valeur saisie ni celle du dossier. */
export interface StepSnapshotField {
  label: string;
  kind: FormFieldKind;
  required: boolean;
  status: StepFieldStatus;
  /** Donnée du dossier visée (`driver.birthDate`), ou null si le champ n'est relié à rien. */
  path: string | null;
  failure?: FillFailureCode;
  /** Nombre d'options d'une liste (une liste vide ou qui se charge plus tard explique souvent un `no_option`). */
  optionCount?: number;
  /** Libellés des options d'un champ en échec (STEP_SNAPSHOT_MAX_OPTIONS au plus) : pourquoi aucune n'a été choisie. */
  options?: string[];
}

/** Photo de l'étape où le parcours s'est arrêté : de quoi corriger l'extranet sans voir la page. */
export interface BlockedStepSnapshot {
  /** Numéro d'étape affiché par l'extranet (« Étape 2/5 »), ou null. */
  stepNumber: number | null;
  fields: StepSnapshotField[];
  /** Libellés des boutons visibles (« Suivant », « Rechercher », « Ajouter un sinistre »). */
  buttons: string[];
}

/** extensionReports/{id} : créé par l'extension, lu seulement par les opérateurs (console). */
export interface ExtensionReport {
  id: string;
  insurerId: string;
  /** Origine de l'extranet (« https://extranet.assureur-a.fr »), jamais l'URL complète (elle peut porter des paramètres). */
  origin: string;
  step: ExtensionReportStep;
  issue: ExtensionReportIssue;
  /** Avec `step_blocked` et `advance_refused` seulement. */
  snapshot?: BlockedStepSnapshot;
  at?: TimestampLike;
}

// ── Mémoire partagée des formulaires (AUCUNE donnée client) ────────────────
/** Types de champs d'un extranet (analyse du DOM par l'extension). */
export const FORM_FIELD_KINDS = ['text', 'number', 'date', 'select', 'radio', 'checkbox', 'textarea', 'autocomplete'] as const;
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

export interface FormMemoryField {
  /** Identifiant du champ dans le formulaire (type + nom/id/libellé) : STRUCTURE, jamais une valeur saisie. */
  fieldKey: string;
  label: string | null;
  type: FormFieldKind;
  order: number;
  /** Chemin canonique associé, ou null : « ce champ n'a pas d'équivalent » est lui aussi appris. */
  canonicalPath: CanonicalPath | null;
  confidence: number;
}

/**
 * formMemories/{memoryKey} : ce que l'extension a appris d'un formulaire d'extranet, partagé par tous les cabinets.
 * `memoryKey` = sha256(`${origin}|${formFingerprint}`) en hexadécimal, tronqué à 32 caractères.
 * Écrit uniquement par les functions `memoires-*` (structure validée) ; lu par l'extension.
 */
export interface FormMemory {
  id: string;
  /** Origine de l'extranet, ex. « https://extranet.assureur-a.fr ». */
  origin: string;
  formFingerprint: string;
  version: number;
  fields: FormMemoryField[];
  /** Nombre de fois où la mémoire a servi à remplir un formulaire. */
  hits: number;
  /** Signalements d'échec (par des cabinets distincts) ; à 2, la mémoire est invalidée et réapprise. */
  failures?: number;
  invalidatedAt?: TimestampLike | null;
  lastUsedAt?: TimestampLike;
  createdAt?: TimestampLike;
}
