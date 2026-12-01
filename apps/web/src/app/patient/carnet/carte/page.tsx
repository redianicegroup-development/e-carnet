import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Informations de ma carte virtuelle — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetCartePage() {
  return <PatientCarnet section="carte" />;
}
