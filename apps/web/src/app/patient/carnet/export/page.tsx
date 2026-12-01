import { PatientCarnet } from "../../../../components/PatientCarnet";

export const metadata = { title: "Exporter mon carnet — Mon E-Carnet", robots: { index: false, follow: false } };

export default function PatientCarnetExportPage() {
  return <PatientCarnet section="export" />;
}
