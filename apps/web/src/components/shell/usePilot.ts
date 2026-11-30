"use client";

import { useCallback } from "react";
import { pilotIsOpen, type PilotFeature } from "../../lib/pilot";
import { useSpaceAccount } from "./SpaceShell";

/* Fonctions ouvertes par le niveau de pilote (lu dans /me par le shell). Hors d'un espace, ou avec une API pas encore à jour : tout est ouvert. */
export function usePilotOpen(): (feature: PilotFeature) => boolean {
  const pilot = useSpaceAccount()?.pilot;
  return useCallback((feature: PilotFeature) => pilotIsOpen(pilot, feature), [pilot]);
}

export function usePilotFeature(feature: PilotFeature): boolean {
  return pilotIsOpen(useSpaceAccount()?.pilot, feature);
}
