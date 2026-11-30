/* Pilotes de lancement, côté écrans. Le serveur envoie dans `/me` le niveau et la liste des fonctions OUVERTES (clé `pilot`) ;
   les écrans cachent le reste. La liste fait déjà la part des interrupteurs des settings (labo, adressages, bris de glace…).
   Un changement de niveau dans la console s'applique ici à l'actualisation de la page ou à la prochaine connexion.
   Le serveur ferme aussi ces fonctions de son côté : cacher n'est qu'un confort d'affichage. Catalogue serveur : apps/identity/pilot.py. */

export type PilotFeature =
  | "vaccinations"
  | "appointments"
  | "children"
  | "trusted_contacts"
  | "emergency_card_public"
  | "medication_reminders"
  | "measurements"
  | "export"
  | "nearby_establishments"
  | "preconsultation_templates"
  | "follow_up_plans"
  | "laboratory"
  | "guest_mode"
  | "referrals"
  | "representation_transfer"
  | "access_summary"
  | "break_glass"
  | "record_opening"
  | "billing"
  | "ads";

export type PilotLevel = 1 | 2 | 3;
export type PilotState = { level: PilotLevel; features: PilotFeature[] };

/** Fonction ouverte ? Sans information de pilote (API pas encore à jour), tout reste ouvert comme avant. */
export function pilotIsOpen(pilot: PilotState | null | undefined, feature: PilotFeature): boolean {
  if (!pilot || !Array.isArray(pilot.features)) return true;
  return pilot.features.includes(feature);
}

/* Pages entières d'une fonction : un lien direct, un favori ou une notification qui y mène renvoie à l'accueil de l'espace. */
export const PILOT_ROUTES: ReadonlyArray<{ prefix: string; feature: PilotFeature }> = [
  { prefix: "/patient/agenda", feature: "appointments" },
  { prefix: "/patient/proches", feature: "trusted_contacts" },
  { prefix: "/patient/transfert", feature: "representation_transfer" },
  { prefix: "/patient/adressages", feature: "referrals" },
  { prefix: "/patient/parametres/etablissements-proches", feature: "nearby_establishments" },
  { prefix: "/professionnel/agenda", feature: "appointments" },
  { prefix: "/professionnel/adressages", feature: "referrals" },
  { prefix: "/professionnel/urgence", feature: "break_glass" },
  { prefix: "/professionnel/parametres/etablissements-proches", feature: "nearby_establishments" },
  { prefix: "/etablissement/modeles", feature: "preconsultation_templates" },
  { prefix: "/etablissement/urgences", feature: "break_glass" },
  { prefix: "/etablissement/parametres/etablissements-proches", feature: "nearby_establishments" },
  { prefix: "/laboratoire", feature: "laboratory" },
];

function matches(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** La page demandée appartient-elle à une fonction fermée ? Renvoie la fonction, ou null. */
export function lockedFeatureForPath(pathname: string | null | undefined, pilot: PilotState | null | undefined): PilotFeature | null {
  if (!pathname || !pilot) return null;
  const route = PILOT_ROUTES.find((item) => matches(pathname, item.prefix));
  return route && !pilotIsOpen(pilot, route.feature) ? route.feature : null;
}
