"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPost } from "../infrastructure/api/client";
import { usePilotFeature } from "./shell/usePilot";
import "./ad-banner.css";

type Banner = { id: string; alt_text: string; link_url: string; label: string; desktop_url: string; mobile_url: string };

/* Bannière « Sponsorisé » des accueils des quatre espaces (patient, professionnel, établissement, laboratoire). Une seule, jamais dans le carnet,
   la consultation, le QR ni la carte d'urgence. Aucun ciblage : tout le monde voit la même.
   « ads » est une fonction du pilote 1 (donc ouverte à tous les niveaux) : le composant reste branché sur le pilote comme toute fonction, et ne demande rien tant qu'elle serait fermée.
   Rien ne s'affiche non plus tant que la diffusion n'est pas activée côté serveur (ADS_ENABLED). */
export function SpaceBanner() {
  const open = usePilotFeature("ads");
  const [banner, setBanner] = useState<Banner | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    apiGet<Banner | null>("/api/v1/advertising/banner/")
      .then((data) => { if (active) setBanner(data && typeof data === "object" && "id" in data ? data : null); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [open]);
  if (!open || !banner) return null;
  const picture = (
    <picture>
      <source media="(max-width: 640px)" srcSet={banner.mobile_url} />
      <img src={banner.desktop_url} alt={banner.alt_text} width={1500} height={500} loading="lazy" decoding="async" />
    </picture>
  );
  return (
    <aside className="ad-banner" aria-label="Publicité">
      <span className="ad-banner__tag">{banner.label}</span>
      {banner.link_url
        ? <a className="ad-banner__link" href={banner.link_url} target="_blank" rel="noopener noreferrer sponsored" onClick={() => { void apiPost(`/api/v1/advertising/banners/${banner.id}/click/`, {}).catch(() => undefined); }}>{picture}</a>
        : picture}
      <p className="ad-banner__note muted">Cette publicité n’utilise pas vos données de santé.</p>
    </aside>
  );
}
