// Lot 5 (13/12/2026) : les vaccinations seront saisies par les agents de vaccination, pas par le patient.
// Le bouton est caché côté écran ET l'écriture est refusée côté serveur (cacher un bouton ne suffit pas).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");
const api = (rel) => readFileSync(`${root}../api/${rel}`, "utf8");

test("le formulaire « Ajouter au carnet » n'est affiché que si l'interrupteur est ouvert, et il est fermé par défaut", () => {
  const source = read("src/components/Vaccinations.tsx");
  assert.match(source, /const ENTRY_OPEN = process\.env\.NEXT_PUBLIC_ECARNET_PATIENT_VACCINATION_ENTRY === "true";/);
  assert.match(source, /\{ENTRY_OPEN && <form className="stack" onSubmit=\{submit\}>/);
  assert.match(source, /<\/form>\}/, "le formulaire est bien refermé dans l'expression conditionnelle");
});

test("fermé, l'écran dit pourquoi : saisie réservée aux agents de vaccination, sans promettre une date", () => {
  const source = read("src/components/Vaccinations.tsx");
  assert.match(source, /saisies par les agents de vaccination/);
  assert.match(source, /vous ne pouvez pas les ajouter vous-même/);
  assert.doesNotMatch(source, /bientôt|prochainement|dès demain/i);
});

test("fermé, l'écran ne charge pas la liste des documents, qui ne sert qu'au formulaire", () => {
  const source = read("src/components/Vaccinations.tsx");
  assert.match(source, /ENTRY_OPEN \? apiGet<MedicalDocument\[\]>\("\/api\/v1\/patient\/care\/documents\/"\)/);
});

test("la liste des vaccinations du patient reste lisible : seule l'écriture est fermée", () => {
  const source = read("src/components/Vaccinations.tsx");
  assert.match(source, /apiGet<Vaccination\[\]>\("\/api\/v1\/patient\/care\/vaccinations\/"\)/);
  assert.match(source, /Aucune vaccination renseignée pour le moment\./);
});

test("le serveur refuse l'écriture du patient avant toute validation, et l'interrupteur est fermé par défaut", () => {
  const views = api("apps/care/views.py");
  const post = views.slice(views.indexOf("class PatientVaccinationListCreateView"), views.indexOf("class ", views.indexOf("class PatientVaccinationListCreateView") + 10));
  assert.match(post, /if not getattr\(settings, "ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED", False\):\s+raise PermissionDenied\(PATIENT_VACCINATION_ENTRY_CLOSED\)/);
  assert.ok(post.indexOf("PermissionDenied") < post.indexOf("VaccinationSerializer(data=request.data)"), "le refus passe avant la validation");
  assert.match(api("config/settings.py"), /ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED = os\.environ\.get\("ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED", "false"\)\.lower\(\) == "true"/);
});

test("la confirmation par un professionnel n'est pas touchée", () => {
  const urls = api("apps/care/urls.py");
  assert.match(urls, /access-grants\/<uuid:grant_id>\/vaccinations\/<uuid:pk>\/confirm\//);
});

test("les modèles d'environnement documentent les deux interrupteurs, fermés", () => {
  assert.match(readFileSync(`${root}../../.env.example`, "utf8"), /^ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED=false$/m);
  assert.match(api(".env.production.example"), /^ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED=false$/m);
});
