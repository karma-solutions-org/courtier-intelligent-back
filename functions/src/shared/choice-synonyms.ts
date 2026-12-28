// ⚠️ Copie générée par scripts/sync-shared.mjs — ne pas modifier ici.
/**
 * Façons de nommer, chez un assureur ou sur un document, les valeurs canoniques du questionnaire. Les clés sont les codes
 * du questionnaire (`choices[].value`) : un code absent d'ici ne se rapproche que par ses mots.
 */
export const CHOICE_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  prive: ['prive', 'personnel', 'loisirs', 'promenade', 'usage prive'],
  prive_trajet: ['trajet', 'trajets', 'domicile travail', 'prive et trajet'],
  professionnel: ['professionnel', 'pro', 'affaires', 'deplacements professionnels', 'tournees'],
  garage_prive: ['garage', 'box', 'garage ferme', 'garage prive'],
  parking_ferme: ['parking ferme', 'parking', 'parking securise', 'parking prive'],
  voie_publique: ['voie publique', 'rue', 'dans la rue', 'sur la voie publique'],
  voiture: ['voiture', 'vp', 'vehicule de tourisme', 'tourisme', 'auto'],
  utilitaire: ['utilitaire', 'vu', 'camionnette', 'vehicule utilitaire'],
  moto: ['moto', 'deux roues', '2 roues', 'motocyclette'],
  AAC: ['aac', 'conduite accompagnee'],
  // Civilité : « Monsieur / Madame » (Zephir) ↔ « Homme / Femme » (Oyat).
  Monsieur: ['homme', 'masculin', 'monsieur', 'm', 'mr'],
  Madame: ['femme', 'feminin', 'madame', 'mme'],
  non_paiement: ['non paiement', 'defaut de paiement', 'impaye', 'cotisation'],
  sinistres: ['sinistre', 'sinistralite'],
  fausse_declaration: ['fausse declaration', 'declaration inexacte'],
  alcoolemie: ['alcool', 'alcoolemie', 'stupefiants'],
  autre: ['autre', 'autres'],
  // Catégorie socio-professionnelle.
  salarie_prive: ['salarie', 'salarie du prive', 'salarie secteur prive', 'employe', 'salarie non cadre'],
  fonctionnaire: ['fonctionnaire', 'salarie du public', 'agent public', 'secteur public', 'agent de l etat'],
  cadre: ['cadre', 'cadre superieur', 'profession intermediaire'],
  artisan_commercant: ['artisan', 'commercant', 'artisan commercant', 'chef d entreprise'],
  profession_liberale: ['profession liberale', 'liberal', 'travailleur independant'],
  retraite: ['retraite', 'retraites'],
  etudiant: ['etudiant', 'eleve', 'apprenti'],
  sans_activite: ['sans activite', 'sans profession', 'sans emploi', 'demandeur d emploi', 'chomeur', 'au foyer'],
  chef_entreprise: ['chef d entreprise', 'chefs d entreprise', 'dirigeant', 'dirigeant de societe', 'gerant'],
  agriculteur: ['agriculteur', 'exploitant agricole', 'agricole'],
  vrp: ['vrp', 'commercial itinerant', 'representant', 'voyageur representant placier'],
  // Type de sinistre.
  materiel: ['materiel', 'dommages materiels', 'accident materiel', 'dommage materiel'],
  corporel: ['corporel', 'dommages corporels', 'accident corporel', 'dommage corporel'],
  bris_de_glace: ['bris de glace', 'bris de glaces', 'bdg', 'vitrage'],
  vol: ['vol', 'vol du vehicule', 'tentative de vol'],
  incendie: ['incendie', 'feu'],
  // Énergie du véhicule : les extranets reprennent souvent les codes de la carte grise (P.3).
  diesel: ['diesel', 'gazole', 'gasoil', 'go'],
  essence: ['essence', 'es', 'sans plomb', 'super'],
  hybride: ['hybride', 'hybride essence', 'hybride diesel', 'eh', 'gh'],
  hybride_rechargeable: ['hybride rechargeable', 'phev', 'ee', 'gl'],
  electrique: ['electrique', 'el', 'electricite'],
  gpl: ['gpl', 'gaz de petrole liquefie', 'pe'],
  ethanol: ['ethanol', 'e85', 'superethanol', 'fe'],
};
