// ⚠️ Copie générée par scripts/sync-shared.mjs — ne pas modifier ici.
import type { CanonicalPath, CanonicalValue } from './canonical-paths.js';
import type { DossierDocumentType } from './documents.js';
import type { TimestampLike } from './models.js';
import type { NeedInput } from './need.js';

/**
 * Chat de la page d'accueil (D-08, D-11) : l'IA ne fait que proposer une action de cette liste fermée. La function
 * `chat-envoyer` la contrôle et la renvoie ; l'app l'exécute par ses services existants, avec les droits du courtier,
 * puis en rend compte à `chat-terminerAction`.
 */
export const CHAT_ACTION_TYPES = [
  'chercher_client',
  'creer_client',
  'creer_dossier',
  'enregistrer_reponses',
  'lire_document',
  'valider_besoin',
  'lancer_tarification',
] as const;
export type ChatActionType = (typeof CHAT_ACTION_TYPES)[number];

/** Libellé d'une action, et confirmation exigée du courtier avant de l'exécuter (chercher et lire n'écrivent rien). */
export const CHAT_ACTIONS: Readonly<Record<ChatActionType, { label: string; confirm: boolean }>> = {
  chercher_client: { label: 'Chercher le client', confirm: false },
  creer_client: { label: 'Créer le client', confirm: true },
  creer_dossier: { label: 'Créer le dossier', confirm: true },
  enregistrer_reponses: { label: 'Enregistrer les réponses', confirm: true },
  lire_document: { label: 'Lire un document', confirm: false },
  valider_besoin: { label: 'Valider la couverture souhaitée', confirm: true },
  lancer_tarification: { label: 'Lancer la tarification', confirm: true },
};

export const isChatActionType = (value: unknown): value is ChatActionType =>
  typeof value === 'string' && (CHAT_ACTION_TYPES as readonly string[]).includes(value);

/** Fiche client proposée : les champs que `assures-creer` accepte ; `null` = pas donné par le courtier. */
export interface ChatClient {
  type: 'particulier' | 'pro';
  civilite: 'M.' | 'Mme' | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  siret: string | null;
  birthDate: string | null;
  email: string | null;
  phone: string | null;
  address: { street: string | null; postalCode: string | null; city: string | null };
}

/** Réponse proposée à une question du questionnaire, déjà contrôlée (`validateAnswer`). */
export interface ChatAnswer {
  path: CanonicalPath;
  label: string;
  value: CanonicalValue;
}

/** Action proposée au courtier. Les identifiants viennent de la conversation, jamais de l'IA. */
export type ChatAction =
  | { type: 'chercher_client'; query: string }
  | { type: 'creer_client'; client: ChatClient }
  | { type: 'creer_dossier'; assureId: string; productId: string }
  | { type: 'enregistrer_reponses'; dossierId: string; answers: ChatAnswer[] }
  | { type: 'lire_document'; dossierId: string; documentType: DossierDocumentType | null }
  /** Le dossier est complet (il peut encore être en « brouillon ») : l'app le passe en « complet », enregistre le besoin et le valide. */
  | { type: 'valider_besoin'; dossierId: string; need: NeedInput }
  | { type: 'lancer_tarification'; dossierId: string; insurerIds: string[] };

/** Ce que l'app a fait de l'action proposée. */
export const CHAT_ACTION_OUTCOMES = ['done', 'cancelled', 'failed'] as const;
export type ChatActionOutcome = (typeof CHAT_ACTION_OUTCOMES)[number];
export type ChatActionStatus = 'proposed' | ChatActionOutcome;

/** Pourquoi un message du courtier n'a pas eu de réponse : il reste dans la conversation et se renvoie. */
export type ChatFailure = 'ia_quota' | 'ia_upstream' | 'ia_not_configured' | 'error';

/** ci_cabinets/{id}/ci_members/{uid}/ci_chats/{chatId} : lisible par ce courtier seul, écrit par les functions. */
export interface ChatConversation {
  id: string;
  /** Début du premier message. */
  title: string;
  /** Client, produit et dossier dont on parle. */
  assureId: string | null;
  productId: string | null;
  dossierId: string | null;
  /** Client cherché, proposé à la création s'il n'est pas trouvé. */
  pendingClient?: ChatClient | null;
  createdAt?: TimestampLike;
  updatedAt?: TimestampLike;
  /** Suppression automatique (D-11) : CHAT_RETENTION_MONTHS après le dernier message. */
  expiresAt?: TimestampLike;
}

/** …/ci_chats/{chatId}/ci_messages/{messageId} */
export interface ChatMessage {
  id: string;
  role: 'courtier' | 'assistant';
  text: string;
  createdAt?: TimestampLike;
  /** Message du courtier resté sans réponse. */
  failure?: ChatFailure | null;
  action?: ChatAction | null;
  actionStatus?: ChatActionStatus | null;
}

/** Réponse de `chat-envoyer` et de `chat-terminerAction`. */
export interface ChatReply {
  chatId: string;
  messageId: string;
  text: string;
  action: ChatAction | null;
}

/** Durée de conservation d'une conversation après son dernier message (D-11). */
export const CHAT_RETENTION_MONTHS = 3;
/** Longueur maximale d'un message du courtier. */
export const CHAT_MAX_MESSAGE = 4000;

/** Date de suppression d'une conversation dont le dernier message date de `from`. */
export function chatExpiresAt(from: Date): Date {
  const expires = new Date(from);
  expires.setUTCMonth(expires.getUTCMonth() + CHAT_RETENTION_MONTHS);
  // 30 novembre + 3 mois = « 30 février » : on garde le dernier jour du mois plutôt que de déborder sur mars.
  if (expires.getUTCDate() !== from.getUTCDate()) expires.setUTCDate(0);
  return expires;
}
