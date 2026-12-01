import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Déclarations et mesures de santé — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetDeclarationsPage() {
  return <PatientCarnet section="declarations" />;
}
