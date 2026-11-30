"use client";

import { useSyncExternalStore } from "react";
import { PageHeader } from "./ui/PageHeader";
import { CollapsibleSection } from "./ui/CollapsibleSection";
import { PatientAccessGrants } from "./PatientAccessGrants";
import { PatientConsultations } from "./PatientConsultations";
import { Vaccinations } from "./Vaccinations";
import { HealthMeasurements } from "./HealthMeasurements";
import { usePilotOpen } from "./shell/usePilot";

/* 4e onglet du patient : l'historique de tout. Les consultations validées, les vaccins, les mesures, et surtout qui a eu accès
   à ses données (avec les demandes qui attendent encore une réponse). Ajouter ou corriger se fait dans « Mon carnet ».
   `#acces` (notification, lien d'une ancienne page) ouvre directement la tuile des accès. */
const subscribeToHash = (onChange: () => void) => { window.addEventListener("hashchange", onChange); return () => window.removeEventListener("hashchange", onChange); };

export function PatientHistory() {
  // Le fragment de l'URL (#acces) est lu comme une source externe : rien n'est écrit dans l'état pendant le rendu, et le serveur voit toujours « fermé ».
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => "");
  const openAccess = hash === "#acces";
  const pilotOpen = usePilotOpen();
  const vaccines = pilotOpen("vaccinations");
  const measures = pilotOpen("measurements");
  const lead = ["Consultations", vaccines ? "vaccins" : "", measures ? "mesures" : ""].filter(Boolean).join(", ") + " et accès donnés à vos données.";
  return (
    <div className="stack-lg">
      <PageHeader title="Tout ce qui s’est passé" lead={lead} />
      <div className="section-grid" id="acces">
        {/* Les tuiles d'abord, puis « Mes consultations » (toujours dépliée) : décision du 19/11/2026. */}
        <CollapsibleSection key={openAccess ? "acces-ouvert" : "acces-ferme"} title="Accès à mes données" solo icon="eye" hint="Qui, quand, combien de temps" initiallyOpen={openAccess}><PatientAccessGrants part="log" /></CollapsibleSection>
        {vaccines && <CollapsibleSection title="Mes vaccins" solo icon="drop" hint="Déclarés et confirmés"><Vaccinations /></CollapsibleSection>}
        {measures && <CollapsibleSection title="Mes mesures de santé" icon="chart" hint="Évolution dans le temps"><HealthMeasurements /></CollapsibleSection>}
        <CollapsibleSection title="Mes consultations" solo alwaysOpen icon="stethoscope" hint="À venir, passées, pré-consultations"><PatientConsultations /></CollapsibleSection>
      </div>
    </div>
  );
}
