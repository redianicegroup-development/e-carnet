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

/* Diaporama : toutes les bannières en cours défilent toutes les 4 secondes (8 au plus, comme le serveur). */
export const AD_SLIDE_MS = 4000;
export const AD_MAX_SLIDES = 8;
/* Glissement du doigt (ou de la souris) : au-delà de ce nombre de pixels on change de bannière ; en deçà de AD_TAP_PX c'est un clic. */
export const AD_SWIPE_PX = 40;
export const AD_TAP_PX = 8;

export type AdSlide = { id: string; alt_text: string; link_url: string; label: string; animated: boolean; desktop_url: string; mobile_url: string };

function asSlide(value: unknown): AdSlide | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.desktop_url !== "string" || typeof raw.mobile_url !== "string") return null;
  return {
    id: raw.id,
    alt_text: typeof raw.alt_text === "string" ? raw.alt_text : "Bannière sponsorisée",
    link_url: typeof raw.link_url === "string" ? raw.link_url : "",
    label: typeof raw.label === "string" && raw.label ? raw.label : "Sponsorisé",
    animated: raw.animated === true,
    desktop_url: raw.desktop_url,
    mobile_url: raw.mobile_url,
  };
}

/* Lit la réponse de /advertising/banner/ : le nouveau format (`items`) comme l'ancien (une seule bannière à la racine, serveur pas encore à jour). */
export function adSlidesFrom(data: unknown): AdSlide[] {
  if (!data || typeof data !== "object") return [];
  const items = (data as { items?: unknown }).items;
  const source = Array.isArray(items) ? items : [data];
  const slides: AdSlide[] = [];
  for (const entry of source) {
    const slide = asSlide(entry);
    if (slide && !slides.some((known) => known.id === slide.id)) slides.push(slide);
    if (slides.length === AD_MAX_SLIDES) break;
  }
  return slides;
}

/* Bannière suivante (step = 1) ou précédente (step = -1), en boucle. */
export function nextSlide(index: number, count: number, step = 1): number {
  if (count <= 0) return 0;
  return (((index + step) % count) + count) % count;
}

/* Fin d'un glissement : -1 (précédente), 0 (on reste), +1 (suivante). Glisser vers la gauche montre la suivante. */
export function swipeStep(deltaX: number): -1 | 0 | 1 {
  if (deltaX <= -AD_SWIPE_PX) return 1;
  if (deltaX >= AD_SWIPE_PX) return -1;
  return 0;
}

/* Première image seulement d'une bannière animée (personnes qui demandent moins d'animations). */
export function stillUrl(url: string): string {
  return url.includes("?") ? `${url}&still=1` : `${url}?still=1`;
}
