import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Rappels de médicaments — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetRappelsPage() {
  return <PatientCarnet section="rappels" />;
}
