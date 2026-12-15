// Audit A11, lot 5 (13/12/2026) : on garde la traduction Google dans l'espace patient et on marque « ne pas traduire » sur les données de santé.
// Ce test est un cliquet : tout composant qui affiche des données de santé du patient doit être marqué, hors périmètre (espace où la traduction
// n'est jamais activée), ou figurer dans la liste « reste à marquer ». Un composant nouveau et non classé fait échouer le test ; un composant
// marqué qui reste dans la liste aussi (la liste ne peut que rétrécir). Aucune donnée de santé n'est envoyée à Google tant que la liste n'est pas vide
// ET que l'autorisation ARTCI n'est pas obtenue : l'interrupteur NEXT_PUBLIC_ECARNET_TRANSLATE_PATIENT=false reste le secours.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const componentsDir = join(root, "src/components");
const language = await import("../src/lib/language.ts");

const HEALTH = /api\/v1\/patient\/(care|declarations|emergency-card|record-views|referrals|profile)|\/(care-records|vitals|measurement-types|lab-results|preconsult)["']/;
const MARK = /translate="no"|notranslate|NoTranslate/;
/* Espaces où la traduction n'est jamais activée (liste blanche de language.ts) : professionnel, établissement, laboratoire. */
const OUT_OF_SCOPE = /^(Professional|Establishment|Laboratory)|^PrescriptionTemplateSettings\.tsx$/;

/* Reste à marquer (espace patient et composants partagés). Retirer une ligne dès que le composant est marqué. */
const PENDING = [
  "PatientAccessGrants.tsx",
  "PatientAgenda.tsx",
  "PatientEmergencyCardSettingsClient.tsx",
  "PatientGuestProfessional.tsx",
  "PatientHealthSettingsClient.tsx",
  "PatientHome.tsx",
  "PatientHomeIdentity.tsx",
  "PatientIdentityFields.tsx",
  "PatientKpis.tsx",
  "PatientNotifications.tsx",
  "PatientReferralsClient.tsx",
  "PatientShareQr.tsx",
  "PatientToday.tsx",
  "ProfileSummary.tsx",
  "consultation/ConsultationParts.tsx",
  "ConsultationSealPanel.tsx",
  "consultation/ConsultationValidation.tsx",
  "consultation/OrderPickers.tsx",
  "notifications/NotificationBell.tsx",
  "prescription/PrescriptionViewer.tsx",
];

/* Priorité décidée : documents, mesures, plans de suivi, historique ; puis médicaments, examens en attente, vaccins et pré-consultations. */
const MARKED_NOW = [
  "MedicalDocuments.tsx", "HealthMeasurements.tsx", "FollowUpPlans.tsx", "PatientConsultations.tsx", "consultation/ConsultationCard.tsx",
  "Vaccinations.tsx", "MedicationReminders.tsx", "PatientPendingConsultations.tsx", "PatientPreconsultations.tsx", "PatientCarnet.tsx",
  "prescription/PrescriptionSheet.tsx", "PublicEmergencyCard.tsx", "emergency-card/EmergencyCardVisual.tsx",
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [join(dir, entry.name)] : []));
}
const files = walk(componentsDir).map((path) => ({ rel: relative(componentsDir, path), name: basename(path), source: readFileSync(path, "utf8") }));
const health = files.filter((file) => HEALTH.test(file.source));

test("les espaces hors périmètre ne sont jamais traduisibles, même interrupteur patient ouvert", () => {
  for (const path of ["/professionnel", "/professionnel/consultations", "/etablissement", "/etablissement/patients", "/laboratoire", "/admin", "/staff", "/surveillance", "/urgence/abc"]) {
    assert.equal(language.translationAllowedOnPath(path, true), false, path);
  }
  assert.equal(language.translationAllowedOnPath("/patient/carnet", true), true);
  assert.equal(language.translationAllowedOnPath("/patient/carnet", false), false, "l'interrupteur coupe l'espace patient d'un coup");
});

test("chaque composant de santé est marqué, hors périmètre ou dans la liste « reste à marquer »", (t) => {
  const unclassified = health.filter((file) => !MARK.test(file.source) && !OUT_OF_SCOPE.test(file.name) && !PENDING.includes(file.rel)).map((file) => file.rel);
  assert.deepEqual(unclassified, [], `composants de santé sans « ne pas traduire » et absents de la liste : ${unclassified.join(", ")}`);
  const remaining = health.filter((file) => !MARK.test(file.source) && !OUT_OF_SCOPE.test(file.name)).length;
  t.diagnostic(`reste à marquer : ${remaining} composant(s) sur ${health.filter((file) => !OUT_OF_SCOPE.test(file.name)).length} dans l'espace patient et le partagé`);
});

test("la liste « reste à marquer » ne garde ni composant déjà marqué ni fichier disparu", () => {
  const byRel = new Map(files.map((file) => [file.rel, file]));
  const stale = PENDING.filter((rel) => !byRel.has(rel) || MARK.test(byRel.get(rel).source) || !HEALTH.test(byRel.get(rel).source));
  assert.deepEqual(stale, [], `à retirer de la liste : ${stale.join(", ")}`);
});

test("les composants prioritaires portent bien la marque", () => {
  const byRel = new Map(files.map((file) => [file.rel, file]));
  for (const rel of MARKED_NOW) {
    assert.ok(byRel.has(rel), `${rel} introuvable`);
    assert.match(byRel.get(rel).source, MARK, `${rel} n'est pas marqué`);
  }
});

test("les données de santé affichées dans les cartes de consultation sont marquées une par une", () => {
  const card = files.find((file) => file.rel === "consultation/ConsultationCard.tsx").source;
  assert.match(card, /<h3 translate="no">\{item\.reason\}<\/h3>/);
  assert.match(card, /<p className="consult-text" translate="no">\{item\.diagnosis\}<\/p>/);
  assert.match(card, /<p className="consult-text" translate="no">\{item\[key\]\}<\/p>/);
  assert.match(card, /<li key=\{line\.id\} aria-label=\{describePrescriptionLine\(line\)\} translate="no">/);
  assert.match(card, /<dd translate="no">\{line\.text\}<\/dd>/);
  assert.match(card, /<NoTranslate>\{exam\.label\}<\/NoTranslate>/);
});

test("les libellés de l'application autour des données restent traduisibles", () => {
  const documents = files.find((file) => file.rel === "MedicalDocuments.tsx").source;
  assert.doesNotMatch(documents, /<section className="card" aria-labelledby="documents-title"[^>]*translate="no"/);
  assert.match(documents, /<h2 id="documents-title">Mes documents<\/h2>/);
});

test("NoTranslate pose la classe Google et l'attribut standard", () => {
  const source = readFileSync(join(componentsDir, "ui/NoTranslate.tsx"), "utf8");
  assert.match(source, /<span className="notranslate" translate="no">\{children\}<\/span>/);
});
