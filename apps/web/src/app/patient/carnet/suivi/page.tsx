import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Mes plans de suivi — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetSuiviPage() {
  return <PatientCarnet section="suivi" />;
}
