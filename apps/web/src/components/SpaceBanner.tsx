"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "../infrastructure/api/client";
import { adAllowedOn, adIsClosed, closeAd } from "../lib/ad-banner";
import type { SpaceId } from "../lib/spaces";
import { usePilotFeature } from "./shell/usePilot";
import "./ad-banner.css";

type Banner = { id: string; alt_text: string; link_url: string; label: string; desktop_url: string; mobile_url: string };

/* Bannière « Sponsorisé » des quatre espaces (patient, professionnel, établissement, laboratoire), montée UNE fois par la coquille.
   Elle est fixée sous l'en-tête, reste visible d'un onglet à l'autre et se ferme avec la petite croix : la fermeture tient jusqu'à la prochaine connexion.
   Jamais dans le carnet, la consultation, le QR, la carte d'urgence ni les dossiers (voir lib/ad-banner.ts). Aucun ciblage : tout le monde voit la même.
   « ads » est une fonction du pilote 1 (donc ouverte à tous les niveaux) : le composant reste branché sur le pilote comme toute fonction, et ne demande rien tant qu'elle serait fermée.
   Rien ne s'affiche non plus tant que la diffusion n'est pas activée côté serveur (ADS_ENABLED). */
export function SpaceBanner({ space, accountId }: { space: SpaceId; accountId: string }) {
  const open = usePilotFeature("ads");
  const pathname = usePathname();
  const [closed, setClosed] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const requested = useRef(false);
  const dock = useRef<HTMLElement>(null);
  const wanted = open && adAllowedOn(space, pathname ?? "") && !closed;

  // Lu après le montage : pas de stockage pendant le rendu serveur.
  useEffect(() => { setClosed(adIsClosed(accountId)); }, [accountId]);

  // Une seule demande pour toute la session de la coquille, même en changeant d'onglet.
  useEffect(() => {
    if (!wanted || requested.current) return;
    requested.current = true;
    apiGet<Banner | null>("/api/v1/advertising/banner/")
      .then((data) => setBanner(data && typeof data === "object" && "id" in data ? data : null))
      .catch(() => { requested.current = false; });
  }, [wanted]);

  // Colle la bannière sous l'en-tête mobile (dont la hauteur varie avec l'encoche) et garde les ancres visibles.
  const shown = wanted && banner !== null;
  useLayoutEffect(() => {
    const element = dock.current;
    if (!shown || !element) return undefined;
    const header = element.closest("main")?.querySelector<HTMLElement>(".space-mobile-header") ?? null;
    const root = document.documentElement;
    const measure = () => {
      element.style.setProperty("--ad-dock-top", `${header ? header.offsetHeight : 0}px`);
      root.style.setProperty("--ad-dock-h", `${element.offsetHeight}px`);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return () => { root.style.removeProperty("--ad-dock-h"); };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (header) observer.observe(header);
    return () => { observer.disconnect(); root.style.removeProperty("--ad-dock-h"); };
  }, [shown]);

  if (!shown || !banner) return null;
  const picture = (
    <picture>
      <source media="(max-width: 640px)" srcSet={banner.mobile_url} />
      <img src={banner.desktop_url} alt={banner.alt_text} width={1500} height={500} decoding="async" />
    </picture>
  );
  return (
    <aside ref={dock} className="ad-dock" aria-label="Publicité">
      <div className="ad-dock__frame">
        <span className="ad-banner__tag">{banner.label}</span>
        {banner.link_url
          ? <a className="ad-banner__link" href={banner.link_url} target="_blank" rel="noopener noreferrer sponsored" onClick={() => { void apiPost(`/api/v1/advertising/banners/${banner.id}/click/`, {}).catch(() => undefined); }}>{picture}</a>
          : picture}
        <button type="button" className="ad-dock__close" aria-label="Fermer la publicité" onClick={() => { closeAd(accountId); setClosed(true); }}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
        </button>
      </div>
      <p className="ad-banner__note muted">Cette publicité n’utilise pas vos données de santé.</p>
    </aside>
  );
}
