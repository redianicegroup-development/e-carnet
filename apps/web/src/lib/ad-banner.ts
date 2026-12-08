import type { SpaceId } from "./spaces";

/* Pages de santé où la publicité n'apparaît JAMAIS : carnet (dont la carte d'urgence), consultations, QR d'accès, dossiers, urgences, dépôts de résultats.
   Partout ailleurs la bannière suit l'utilisateur d'un onglet à l'autre. */
const HEALTH_PAGES: Record<SpaceId, readonly string[]> = {
  patient: ["/patient/carnet", "/patient/consultations", "/patient/acces", "/patient/historique"],
  professional: ["/professionnel/consultations", "/professionnel/patients", "/professionnel/urgence", "/professionnel/acces", "/professionnel/onboarding"],
  establishment: ["/etablissement/dossiers", "/etablissement/urgences", "/etablissement/activation"],
  laboratory: ["/laboratoire/depots", "/laboratoire/scanner"],
};

export function adAllowedOn(space: SpaceId, pathname: string): boolean {
  const path = (pathname || "/").replace(/\/+$/, "") || "/";
  return !HEALTH_PAGES[space].some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/* Fermeture : valable pour la session du navigateur, d'un onglet de l'application à l'autre (et après un rechargement).
   Elle est effacée à la déconnexion et quand la session est perdue : la bannière revient donc à la prochaine connexion. */
const CLOSED_PREFIX = "ecarnet:ad-closed:";

export function adIsClosed(accountId: string): boolean {
  try { return window.sessionStorage.getItem(CLOSED_PREFIX + accountId) === "1"; } catch { return false; }
}

export function closeAd(accountId: string): void {
  try { window.sessionStorage.setItem(CLOSED_PREFIX + accountId, "1"); } catch { /* stockage indisponible : la fermeture vaut pour cet affichage seulement */ }
}

export function resetAdDismissal(): void {
  try {
    const storage = window.sessionStorage;
    for (const key of Object.keys(storage)) if (key.startsWith(CLOSED_PREFIX)) storage.removeItem(key);
  } catch { /* rien à effacer */ }
}
