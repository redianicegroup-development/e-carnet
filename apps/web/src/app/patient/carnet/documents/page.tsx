import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Mes documents — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetDocumentsPage() {
  return <PatientCarnet section="documents" />;
}
