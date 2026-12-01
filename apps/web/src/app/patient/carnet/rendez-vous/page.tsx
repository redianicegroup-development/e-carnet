import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Rendez-vous — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetRendezVousPage() {
  return <PatientCarnet section="rendez-vous" />;
}
