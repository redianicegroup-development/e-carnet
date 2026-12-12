import { redirect } from "next/navigation";

export const metadata = { title: "Mes vaccins — Mon E-Carnet", robots: { index: false, follow: false } };

/* Les vaccins sont saisis par les agents de vaccination : ils ne font plus partie de « Ce que je déclare ». Le patient les retrouve en
   lecture dans Visites > Mes vaccins ; cette ancienne adresse y renvoie (liens enregistrés, notifications). */
export default function PatientCarnetVaccinsPage() {
  redirect("/patient/historique");
}
