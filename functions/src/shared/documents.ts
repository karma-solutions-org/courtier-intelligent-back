// ⚠️ Copie générée par scripts/sync-shared.mjs — ne pas modifier ici.
// Documents d'un dossier (E12) : envoi (carte grise, permis, relevé d'information…) et lecture automatique (OCR).
// Règles communes à l'app (pré-remplissage) et aux functions documents-* (contrôle de la réponse de l'IA).
import { CanonicalPath, CanonicalValue, isCanonicalPath } from './canonical-paths.js';
import { CHOICE_SYNONYMS } from './choice-synonyms.js';
import { Question, QuestionnaireSection } from './models.js';
import { questionFor, validateAnswer } from './questionnaire.js';
import { foldText } from './text.js';

export const DOSSIER_DOCUMENT_TYPES = ['carte_grise', 'permis', 'cin', 'releve_information', 'autre'] as const;
export type DossierDocumentType = (typeof DOSSIER_DOCUMENT_TYPES)[number];

export const DOSSIER_DOCUMENT_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
export const DOSSIER_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

/** En dessous de cette confiance, une valeur lue est proposée décochée, « à confirmer ». */
export const OCR_CONFIDENCE_THRESHOLD = 0.8;

/** Nombre maximal de champs gardés d'une réponse de l'IA. */
export const OCR_MAX_FIELDS = 60;

/**
 * Champs que l'IA peut lire sur chaque type de document (« autre » : aucun, il n'est pas analysé). Les questions ajoutées
 * depuis les extranets (`extra.*` : numéro de permis, civilité…) sont proposées sur tous : l'IA ne garde que celles imprimées.
 */
export const OCR_PATH_PREFIXES: Record<DossierDocumentType, string[]> = {
  // Chaque pièce répond aussi aux questions voisines qu'elle imprime (adresse du titulaire sur la carte grise, immatriculation et
  // usage sur le relevé…) : le maximum du dossier se remplit depuis les documents, sans ressaisie.
  carte_grise: ['vehicle.', 'client.address.', 'extra.'],
  permis: ['driver.', 'extra.'],
  // Pièce d'identité du souscripteur : nom, prénom, date de naissance, numéro, adresse (ancien modèle).
  cin: ['client.', 'driver.firstName', 'driver.lastName', 'driver.birthDate', 'extra.'],
  releve_information: [
    'insuranceHistory.',
    'vehicle.registration',
    'vehicle.brand',
    'vehicle.model',
    'vehicle.usage',
    'driver.firstName',
    'driver.lastName',
    'driver.birthDate',
    'driver.licenseDate',
    'extra.',
  ],
  autre: [],
};

/** Rappel pour les questions ajoutées depuis les extranets : beaucoup ne figurent sur aucun document. */
const EXTRA_HINT =
  "- extra.* : questions propres à un assureur, à lire comme les autres d'après leur libellé. Remplis-les quand la réponse est imprimée " +
  'sur CE document ou s\'en déduit directement (ville de naissance, immatriculation, pays d\'immatriculation, titulaire de la carte grise, ' +
  "nombre de sinistres sur une période, usage professionnel, véhicule actuellement assuré…). Une question oui/non se répond true ou false. " +
  'Sinon, omets-les : jamais de supposition.';

/** Valeur lue sur un document, proposée au courtier (jamais écrite sans son accord). */
export interface OcrField {
  canonicalPath: CanonicalPath;
  value: CanonicalValue;
  /** Confiance de la lecture, entre 0 et 1. */
  confidence: number;
}

export type DossierDocumentStatus = 'uploaded' | 'analyzed' | 'failed';

export function isDossierDocumentType(type: unknown): type is DossierDocumentType {
  return typeof type === 'string' && (DOSSIER_DOCUMENT_TYPES as readonly string[]).includes(type);
}

/** Le type de document peut-il être lu automatiquement ? */
export const isAnalyzableDocumentType = (type: unknown): boolean => isDossierDocumentType(type) && OCR_PATH_PREFIXES[type].length > 0;

/** Dossier Storage des documents d'un dossier. */
export const dossierDocumentsFolder = (cabinetId: string, dossierId: string) => `cabinets/${cabinetId}/dossiers/${dossierId}/documents`;

/** Nom de fichier sûr (lettres sans accent, chiffres, « . _ - »), ne commençant pas par un point, 200 caractères au plus. */
export function safeDocumentFileName(name: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(-120);
  return cleaned || 'document';
}

/** Le chemin d'un document envoyé est-il bien dans le dossier des documents de CE dossier (aucun « .. », aucun sous-dossier) ? */
export function isDossierDocumentPath(path: unknown, cabinetId: string, dossierId: string): path is string {
  const prefix = `${dossierDocumentsFolder(cabinetId, dossierId)}/`;
  if (typeof path !== 'string' || !path.startsWith(prefix)) return false;
  const name = path.slice(prefix.length);
  return /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/.test(name);
}

/** Questions du produit lisibles sur ce type de document. */
export function ocrQuestions(schema: QuestionnaireSection[], type: DossierDocumentType): Question[] {
  const prefixes = OCR_PATH_PREFIXES[type] ?? [];
  return schema.flatMap(s => s.questions).filter(q => prefixes.some(p => q.canonicalPath.startsWith(p)));
}

const DOCUMENT_LABELS: Record<DossierDocumentType, string> = {
  carte_grise: "certificat d'immatriculation (carte grise)",
  permis: 'permis de conduire',
  cin: "carte nationale d'identité",
  releve_information: "relevé d'information d'assurance auto",
  autre: 'document',
};

/** Où lire chaque information sur le document (rubriques officielles), et comment traduire ses codes. */
const DOCUMENT_HINTS: Partial<Record<DossierDocumentType, string[]>> = {
  carte_grise: [
    "Rubriques du certificat d'immatriculation français :",
    "- A : numéro d'immatriculation ; B : date de première immatriculation ; D.1 : marque ;",
    '- D.3 : dénomination commerciale (modèle) ; D.2 : type, variante, version (code constructeur, ex. « FLA0A6 ») ;',
    '- vehicle.version : décris la version en clair, dans cet ordre : cylindrée P.1 en litres arrondie à une décimale (1995 cm3 → 2.0),',
    '  puissance P.2 convertie en chevaux (kW × 1,36, arrondi : 66 kW → 90 ch), carburant (Essence, Gazole…), carrosserie J.3 (Fourgon,',
    '  Berline…), puis le code D.2 entre parenthèses. Ex. « 2.0 90 ch Gazole Fourgon (FLA0A6) ». Omets ce qui n\'est pas imprimé ;',
    '- J.1 : genre national (VP = voiture, CTTE ou VU = utilitaire, MTL/MTT1/MTT2 = moto) ; P.6 : puissance fiscale (CV) ;',
    '- P.3 : type de carburant. Codes : ES = essence ; GO = diesel ; EL = électrique ; EH, GH = hybride (non rechargeable) ;',
    '  EE, GL = hybride rechargeable ; GP, EG = GPL ; FE, FG = superéthanol (E85).',
    "- Date d'achat ou d'établissement de la carte grise (vehicle.purchaseDate ou une question extra.* de ce sens) : rubrique I, date",
    "  de délivrance du certificat actuel (rubrique « Certificat d'immatriculation … JJ/MM/AAAA » du coupon aussi) ;",
    "- Pays d'immatriculation du véhicule (question extra.*) : « France » pour un certificat « République française » (plaque AA-123-AA) ;",
    "- Adresse de stationnement (code postal, ville, vehicle.parking*) ou client.address.* : si rien d'autre n'est imprimé, reprends l'adresse C.3,",
    "  avec une confiance de 0.6 au plus (le stationnement n'est pas écrit sur le document) ;",
    "- Titulaire de la carte grise (question extra.*) : la rubrique C.4a « est le propriétaire du véhicule » vaut pour la personne en C.1 : choisis",
    "  l'option qui désigne le souscripteur / le conducteur principal parmi celles proposées, seulement si C.1 est bien cette personne.",
  ],
  cin: [
    "Carte nationale d'identité : nom (nom de naissance, pas le nom d'usage sauf s'il est seul), prénoms (garder le premier prénom),",
    "date de naissance, numéro du document (client.nationalId). L'adresse n'est imprimée qu'au verso de l'ancien modèle ; sinon, l'omettre.",
    '- Civilité (question extra.*) : d\'après le sexe imprimé (M → homme, F → femme), avec l\'option correspondante ;',
    '- Ville de naissance (question extra.*) : lieu de naissance imprimé.',
    "N'extrais jamais l'email ni le téléphone : ils ne figurent pas sur ce document.",
  ],
  permis: [
    "Rubriques du permis de conduire français : 1 nom, 2 prénoms, 3 date de naissance ; au verso, date d'obtention de chaque catégorie (B, A…).",
    "- driver.birthCountry : pays du lieu de naissance imprimé en 3 entre parenthèses, en français (TUNIS → « Tunisie » ; une ville",
    "  française ou un département → « France »). Omets-le si le lieu n'est pas imprimé ;",
    '- driver.licenseCountry : pays qui a délivré le permis (permis « République française » → « France »).',
    "- driver.licenseDate : date d'obtention de la catégorie B, au verso (ligne B, colonne 10 « Depuis le », ex. 22.02.07 → 2007-02-22).",
    "  JAMAIS la date 4a du recto : c'est la date de délivrance de la carte, pas celle de l'obtention. Recto seul : omets ce champ ;",
    '- Ville de naissance (question extra.*) : lieu imprimé en 3 entre parenthèses (ex. « TUNIS » → « Tunis »).',
  ],
  releve_information: [
    "Relevé d'information : coefficient bonus-malus (CRM), assureur, dates du contrat, et le tableau des sinistres des dernières années.",
    '- insuranceHistory.claims.<n>.* : un sinistre par ligne du tableau, n = 1 pour le plus récent, puis 2, 3… (6 au plus) ;',
    '  .type : nature du sinistre (« matériel », « corporel », « bris de glace », « vol », « incendie », sinon « autre ») ;',
    '  .responsibility : part de responsabilité imprimée (« 0 » non responsable, « 50 » partiellement, « 100 » totalement) ;',
    '  .date : date de survenance du sinistre (pas la date de déclaration ni de règlement).',
    "- Usage professionnel (« Professional use of vehicle », colonne « Usage tournées / tous déplacements ») : « Non » = usage privé ;",
    "  réponds Non (ou false) à toute question d'usage professionnel / tournées, Oui s'il est coché. Une question de type d'usage (privé,",
    "  trajet, tous déplacements) se répond avec l'option correspondante si elle existe ;",
    "- insuranceHistory.seniority (ancienneté d'assurance, en mois) : mois entiers entre le début de couverture du plus ancien contrat",
    "  imprimé et la date du relevé (« Paris, le … ») ; mets une confiance de 0.7 au plus (c'est un minimum) ;",
    "- vehicle.registration, vehicle.brand : repris du bloc « Véhicule(s) assuré(s) » du relevé (aussi pour une question extra.*",
    "  « immatriculation ou nom, n° devis ») ;",
    "- Nombre de sinistres sur N mois (insuranceHistory.* ou extra.*) : compte les lignes du tableau des sinistres datées dans les N mois",
    "  précédant la date du relevé ; 0 si le tableau est vide ;",
    "- driver.licenseDate : date d'obtention du permis imprimée dans le tableau des conducteurs, pour le conducteur principal ;",
    "- Véhicule actuellement assuré (extra.*) : true si la date de fin de couverture est absente, « Inconnue » ou postérieure à la date",
    "  du relevé ; false si elle est passée ;",
    "- N'invente aucune ligne : s'il n'y a pas de sinistre, omets ces champs ; une rubrique illisible d'une ligne est omise seule.",
  ],
};

/** Consigne envoyée à l'IA : uniquement les champs du questionnaire lisibles sur ce type de document. */
export function buildOcrPrompt(type: DossierDocumentType, questions: Question[]): string {
  const fields = questions.map(q => {
    const format =
      q.type === 'date'
        ? 'date AAAA-MM-JJ'
        : q.type === 'number' || q.withKnowledge
          ? 'nombre'
          : q.type === 'boolean'
            ? 'true ou false'
            : q.type === 'choice'
              ? `une valeur parmi ${(q.choices ?? []).map(c => JSON.stringify(c.value)).join(', ')}`
              : 'texte';
    return `- ${q.canonicalPath} (${q.label}) : ${format}`;
  });
  return [
    `Tu lis un ${DOCUMENT_LABELS[type]} joint. Extrais uniquement les champs suivants :`,
    ...fields,
    ...(DOCUMENT_HINTS[type] ? ['', ...DOCUMENT_HINTS[type]] : []),
    ...(questions.some(q => q.canonicalPath.startsWith('extra.')) ? [EXTRA_HINT] : []),
    '',
    "Réponds à un maximum de ces champs : toute réponse imprimée sur le document, ou qui se déduit directement d'une valeur imprimée",
    "(calcul d'une durée entre deux dates, pays d'un document officiel, correspondance avec une option proposée). Pour une déduction,",
    "mets une confiance de 0.7 au plus : le courtier la confirmera. Ne devine jamais situation familiale, profession, revenus ni civilité (sauf sexe imprimé sur le document).",
    'Réponds UNIQUEMENT avec un JSON de la forme {"fields":[{"canonicalPath":"...","value":...,"confidence":0.0}]}.',
    'confidence est ta confiance entre 0 et 1. N\'invente jamais : un champ absent, illisible ou incertain est omis.',
    "N'utilise aucun autre canonicalPath que ceux listés.",
  ].join('\n');
}

/**
 * Consigne de détection : l'IA reconnaît d'abord le type du document parmi ceux proposés, puis n'extrait que les champs de
 * ce type. Un seul appel d'IA par fichier, même quand le courtier n'a pas choisi le type.
 */
export function buildDetectOcrPrompt(questionsByType: Partial<Record<DossierDocumentType, Question[]>>): string {
  const types = Object.keys(questionsByType) as DossierDocumentType[];
  return [
    'Tu lis un document joint. Identifie d\'abord son type parmi :',
    ...types.map(t => `- "${t}" : ${DOCUMENT_LABELS[t]}`),
    '- "autre" : tout autre document',
    'Un recto ou un verso seul reste du même type (ex. verso de carte grise → "carte_grise").',
    '',
    'Puis applique UNIQUEMENT la consigne du type reconnu (aucun champ si "autre") :',
    ...types.flatMap(t => ['', `### Si "${t}"`, buildOcrPrompt(t, questionsByType[t] ?? [])]),
    '',
    'Réponds UNIQUEMENT avec un JSON de la forme {"documentType":"...","fields":[{"canonicalPath":"...","value":...,"confidence":0.0}]}.',
  ].join('\n');
}

/** Type reconnu par l'IA dans sa réponse de détection ; `null` si la réponse n'en donne pas un valide. */
export function parseDetectedType(text: string): DossierDocumentType | null {
  const body = extractJson(text) as { documentType?: unknown } | null;
  // Réponse coupée : le type est écrit en premier, il reste lisible.
  const type = body ? body.documentType : /"documentType"\s*:\s*"(\w+)"/.exec(text)?.[1];
  return isDossierDocumentType(type) ? type : null;
}

/** Le premier objet JSON d'un texte (l'IA l'entoure parfois de ```json … ```). */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Une valeur lue, telle que l'IA l'écrit : objet JSON sans sous-objet. */
const FIELD_OBJECT = /\{[^{}]*"canonicalPath"[^{}]*\}/g;

/**
 * Champs d'une réponse. Une réponse coupée (longueur maximale atteinte) n'est plus un JSON valide : les champs complets
 * sont gardés, celui qui est coupé est perdu, plutôt que de rejeter tout le document.
 */
function readFields(text: string): unknown[] | null {
  const body = extractJson(text) as { fields?: unknown } | null;
  if (body && typeof body === 'object') return Array.isArray(body.fields) ? body.fields : null;
  const complete = [...text.matchAll(FIELD_OBJECT)].flatMap(([json]) => {
    try {
      return [JSON.parse(json) as unknown];
    } catch {
      return [];
    }
  });
  return complete.length ? complete : null;
}

/**
 * Contrôle la réponse de l'IA : seuls les chemins canoniques du questionnaire lisibles sur ce type de document sont gardés,
 * chaque valeur doit passer `validateAnswer`, la confiance est ramenée entre 0 et 1. Un champ vide ou invalide est écarté
 * (jamais de valeur inventée) ; un même champ n'est gardé qu'une fois. Renvoie `null` si la réponse n'est pas un JSON exploitable.
 */
export function parseOcrResponse(text: string, type: DossierDocumentType, schema: QuestionnaireSection[]): OcrField[] | null {
  const received = readFields(text);
  if (!received) return null;
  const prefixes = OCR_PATH_PREFIXES[type] ?? [];
  const fields: OcrField[] = [];
  const seen = new Set<string>();

  for (const raw of received) {
    if (fields.length >= OCR_MAX_FIELDS) break;
    if (typeof raw !== 'object' || raw === null) continue;
    const { canonicalPath: path, value: read, confidence } = raw as Record<string, unknown>;
    if (typeof path !== 'string' || !isCanonicalPath(path) || seen.has(path)) continue;
    if (!prefixes.some(p => path.startsWith(p))) continue;
    const question = questionFor(schema, path);
    if (!question) continue;

    const value = normalizeOcrValue(question, read);
    if (value === null || validateAnswer(question, value)) continue;

    seen.add(path);
    fields.push({ canonicalPath: path, value, confidence: clampConfidence(confidence) });
  }
  return fields;
}

const clampConfidence = (received: unknown): number => {
  // Confiance écrite entre guillemets (« "0.95" ») : la même information.
  const value = typeof received === 'string' && received.trim() ? Number(received) : received;
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 100) / 100 : 0;
};

const fold = (text: string): string =>
  foldText(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** « 5 CV », « 15 000 € », « 0,50 » → 5, 15000, 0.5 ; `null` si le texte ne contient pas un seul nombre. */
function readNumber(text: string): number | null {
  const compact = text.replace(/(\d)[\s\u00a0\u202f]+(?=\d{3}(?!\d))/g, '$1');
  const numbers = compact.match(/-?\d+(?:[.,]\d+)?/g) ?? [];
  // Une date ou un intervalle (« 12/03 », « 2 à 5 ») n'est pas un nombre.
  if (numbers.length !== 1) return null;
  const rest = compact.replace(numbers[0], '').trim();
  return /^[a-zà-ÿ€%.()\s]{0,20}$/i.test(rest) ? Number(numbers[0].replace(',', '.')) : null;
}

/** « 16/10/1985 », « 16.10.85 » → 1985-10-16 (documents français : jour, mois, année) ; `null` si la date n'existe pas. */
export function parseFrenchDate(text: string): string | null {
  const match = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4}|\d{2})$/.exec(text);
  if (!match) return null;
  const [day, month] = [Number(match[1]), Number(match[2])];
  // Permis : l'année n'a que deux chiffres (« 22.02.07 »). Passée l'année en cours, c'est le siècle dernier, sauf pour les dix
  // années à venir : « 30 » peut être 1930 (naissance) ou 2030 (échéance), on ne tranche pas.
  const read = Number(match[3]);
  const ahead = read - (new Date().getFullYear() % 100);
  if (match[3].length === 2 && ahead > 0 && ahead <= 10) return null;
  const year = match[3].length === 4 ? read : read + (ahead > 0 ? 1900 : 2000);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Choix que désigne le texte lu : son code, son libellé ou un synonyme exact (« Gazole » → diesel). Un seul, sinon `null`. */
function readChoice(question: Question, text: string): string | null {
  const choices = question.choices ?? [];
  if (choices.some(choice => choice.value === text)) return text;
  const wanted = fold(text);
  if (!wanted) return null;
  const only = (matches: typeof choices) => (matches.length === 1 ? matches[0].value : null);
  return (
    only(choices.filter(choice => fold(choice.value) === wanted || fold(choice.label) === wanted)) ??
    only(choices.filter(choice => [choice.value, choice.label].some(key => (CHOICE_SYNONYMS[key] ?? []).some(word => fold(word) === wanted))))
  );
}

/**
 * Valeur lue, mise au format du questionnaire ; `null` si elle est vide. L'IA recopie parfois ce qui est imprimé
 * (« 16/10/1985 », « 5 CV », « Gazole », « Oui ») : la même information dans une autre écriture n'est pas perdue. Une
 * valeur qui ne se traduit pas sans deviner est rendue telle quelle, et `validateAnswer` l'écarte.
 */
export function normalizeOcrValue(question: Question, value: unknown): CanonicalValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    value = value.trim();
    if (value === '') return null;
  }
  if (question.withKnowledge) {
    const number = typeof value === 'string' ? readNumber(value) : value;
    return typeof number === 'number' && Number.isFinite(number) ? { value: number, knowledge: 'KNOWN' } : (value as CanonicalValue);
  }
  if (question.type === 'choice' && typeof value === 'number') value = String(value);
  if (question.type === 'text' && typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const text: string = value;
    switch (question.type) {
      case 'number':
        return readNumber(text) ?? text;
      case 'date':
        return parseFrenchDate(text) ?? text;
      case 'boolean':
        return { oui: true, true: true, yes: true, non: false, false: false, no: false }[fold(text)] ?? text;
      case 'choice':
        return readChoice(question, text) ?? text;
    }
  }
  return value as CanonicalValue;
}
