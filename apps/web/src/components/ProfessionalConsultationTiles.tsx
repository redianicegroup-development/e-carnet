"use client";

import { CollapsibleSection } from "./ui/CollapsibleSection";
import { ProfessionalFollowUpPlans } from "./ProfessionalFollowUpPlans";
import { ProfessionalVaccinations } from "./ProfessionalVaccinations";
import { usePilotOpen } from "./shell/usePilot";

/* Tuiles de suivi de l'onglet Suivi du professionnel, selon le niveau de pilote : vaccinations à confirmer (pilote 2), plans de suivi (pilote 3). */
export function ProfessionalConsultationTiles() {
  const pilotOpen = usePilotOpen();
  return (
    <>
      {pilotOpen("follow_up_plans") && <CollapsibleSection title="Plans de suivi" solo icon="chart" hint="Objectifs de suivi"><ProfessionalFollowUpPlans /></CollapsibleSection>}
      {pilotOpen("vaccinations") && <CollapsibleSection title="Vaccinations à confirmer" icon="drop" hint="Preuves à valider"><ProfessionalVaccinations /></CollapsibleSection>}
    </>
  );
}
