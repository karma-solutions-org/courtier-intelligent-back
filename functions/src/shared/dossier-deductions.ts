// ⚠️ Copie générée par scripts/sync-shared.mjs — ne pas modifier ici.
// Ce que le dossier dit déjà, posé autrement par un extranet. Règles UNIQUES, partagées par l'extension (qui remplit le
// champ) et l'app (qui ne redemande pas la réponse au courtier). Rien n'est supposé : une donnée manquante ne donne rien.
import type { CanonicalData, CanonicalPath, CanonicalValue } from './canonical-paths.js';
import { foldText } from './text.js';

const normalize = (text: string): string =>
  foldText(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** `phrase` est-elle dans `text`, en mots entiers ? */
const containsPhrase = (text: string, phrase: string): boolean => ` ${normalize(text)} `.includes(` ${phrase} `);

/** Valeur d'une réponse, sans son niveau de connaissance. */
export type PlainValue = string | number | boolean;

/**
 * Valeur utilisable d'une donnée du dossier. Rien n'est inventé : `null`, absent et chaîne vide n'ont pas de valeur ;
 * un niveau de connaissance « inconnu » ou « l'assuré ne sait pas » non plus (il ne se remplit pas à la place du courtier).
 */
export function valueOf(raw: CanonicalValue | undefined): PlainValue | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'object') return raw.knowledge === 'KNOWN' && raw.value !== null ? raw.value : null;
  if (typeof raw === 'string') return raw.trim() === '' ? null : raw;
  return raw;
}

const sameText = (a: PlainValue | null, b: PlainValue | null): boolean =>
  typeof a === 'string' && typeof b === 'string' && normalize(a) !== '' && normalize(a) === normalize(b);

/** Le conducteur est-il le souscripteur ? Même nom et même prénom au dossier, et pas deux dates de naissance différentes. */
export function driverIsClient(data: CanonicalData): boolean {
  const births = [valueOf(data['client.birthDate']), valueOf(data['driver.birthDate'])];
  if (births[0] !== null && births[1] !== null && births[0] !== births[1]) return false;
  return (
    sameText(valueOf(data['client.lastName']), valueOf(data['driver.lastName'])) &&
    sameText(valueOf(data['client.firstName']), valueOf(data['driver.firstName']))
  );
}

/**
 * Réponse de repli quand le dossier n'a pas la donnée demandée par l'extranet : le véhicule stationne en général à
 * l'adresse du souscripteur, et un véhicule sans date d'achat connue est compté depuis sa mise en circulation.
 * Utilisée même si l'extranet ne marque pas le champ obligatoire (Zephir ne le signale qu'après « Suivant »).
 */
const FALLBACK_PATHS: Partial<Record<CanonicalPath, CanonicalPath>> = {
  'vehicle.parkingPostalCode': 'client.address.postalCode',
  'vehicle.parkingCity': 'client.address.city',
  'vehicle.purchaseDate': 'vehicle.firstRegistrationDate',
};

/**
 * Valeur d'un chemin : celle du dossier, sinon la même information rangée ailleurs dans le dossier. `sure` : faux pour une
 * réponse de repli, vraie en général mais pas toujours (le véhicule peut stationner ailleurs qu'à l'adresse du souscripteur).
 */
export function dossierValue(path: CanonicalPath, data: CanonicalData): { value: PlainValue; sure: boolean } | null {
  const known = (value: PlainValue | null, sure = true) => (value === null ? null : { value, sure });
  const own = valueOf(data[path]);
  if (own !== null) return known(own);
  // Le questionnaire ne demande qu'un téléphone, celui du souscripteur : c'est aussi celui du conducteur si c'est lui.
  if (path === 'driver.phone' && driverIsClient(data)) return known(valueOf(data['client.phone']));
  // Aucun sinistre déclaré : aucun sinistre responsable ni non responsable.
  if (
    (path === 'insuranceHistory.responsibleClaimsCount' || path === 'insuranceHistory.nonResponsibleClaimsCount') &&
    valueOf(data['insuranceHistory.claimsCount']) === 0
  ) {
    return known(0);
  }
  const fallback = FALLBACK_PATHS[path];
  return fallback ? known(valueOf(data[fallback]), false) : null;
}

type Reason = 'non_paiement' | 'sinistres' | 'fausse_declaration' | 'alcoolemie';

/** Mots qui nomment un motif de résiliation dans une question. */
const REASON_WORDS: Record<Reason, string[]> = {
  non_paiement: ['non paiement', 'npp', 'impaye', 'impayes', 'defaut de paiement'],
  sinistres: ['sinistre', 'sinistres', 'sinistralite'],
  fausse_declaration: ['fausse declaration'],
  alcoolemie: ['alcool', 'alcoolemie', 'stupefiant', 'stupefiants'],
};

/** Motif précis que vise une question sur la résiliation, « other » pour « un autre motif », ou `null` (question générale). */
function terminationReasonAsked(label: string): Reason | 'other' | null {
  if (!/\bresili/.test(normalize(label))) return null;
  if (/\b(autre motif|autres motifs|autre raison|motif autre|autre que)\b/.test(normalize(label))) return 'other';
  const named = (Object.keys(REASON_WORDS) as Reason[]).filter(reason => REASON_WORDS[reason].some(word => containsPhrase(label, word)));
  // Plusieurs motifs cités (« non-paiement, sinistre… ») : la question porte sur la résiliation en général.
  return named.length === 1 ? named[0] : null;
}

function terminationAnswer(asked: Reason | 'other', data: CanonicalData, label: string): boolean | null {
  const terminated = valueOf(data['insuranceHistory.wasTerminated']);
  if (terminated === false) return false;
  const reason = valueOf(data['insuranceHistory.terminationReason']);
  if (terminated !== true || typeof reason !== 'string') return null;
  if (asked !== 'other') return reason === asked;
  if (reason === 'non_paiement') return false;
  // « Résilié PAR LA COMPAGNIE pour un autre motif » : il faut savoir que la résiliation vient de l'assureur.
  if (!/\b(par (la|une|votre|un) (compagnie|assureur|precedent assureur)|par l assureur)\b/.test(normalize(label))) return true;
  const byInsurer = valueOf(data['insuranceHistory.terminatedByInsurer']);
  return typeof byInsurer === 'boolean' ? byInsurer : null;
}

/** « Permis obtenu en conduite accompagnée (AAC) ? » : seul un type de permis « AAC » au dossier y répond, par oui. */
function asksAccompaniedDriving(label: string): boolean {
  return containsPhrase(label, 'aac') || foldText(label).includes('conduite accompagnee');
}

/**
 * Réponse à une question Oui / Non déduite d'autres réponses du dossier : « Avez-vous été résilié pour non-paiement ? », le
 * dossier dit s'il y a eu résiliation, par qui et pour quel motif. `value` est `null` si elle ne s'en déduit pas ; `undefined`
 * si la question n'est pas de celles-ci. `path` : la réponse du dossier dont elle se déduit.
 */
export function deducedAnswer(label: string, data: CanonicalData): { path: CanonicalPath; value: boolean | null } | undefined {
  const asked = terminationReasonAsked(label);
  if (asked) return { path: 'insuranceHistory.terminationReason', value: terminationAnswer(asked, data, label) };
  if (asksAccompaniedDriving(label)) {
    return { path: 'driver.licenseType', value: valueOf(data['driver.licenseType']) === 'AAC' ? true : null };
  }
  return undefined;
}
