import { ClinicalGate } from "../../../components/ClinicalGate";
import { ProfessionalConsultations } from "../../../components/ProfessionalConsultations";
import { ProfessionalConsultationTiles } from "../../../components/ProfessionalConsultationTiles";

export const metadata = { title: "Consultations — Mon E-Carnet", robots: { index: false, follow: false } };

export default function ProfessionalConsultationsPage() {
  return <ClinicalGate><ProfessionalConsultations tiles={<ProfessionalConsultationTiles />} /></ClinicalGate>;
}
