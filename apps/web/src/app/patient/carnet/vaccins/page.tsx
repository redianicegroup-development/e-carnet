import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Mes vaccins — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetVaccinsPage() {
  return <PatientCarnet section="vaccins" />;
}
