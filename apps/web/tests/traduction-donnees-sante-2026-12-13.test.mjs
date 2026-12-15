// Audit A11, lot 5 (13/12/2026), terminé le 15/12/2026 : on garde la traduction Google dans l'espace patient et on marque « ne pas traduire » sur les données de santé.
// Ce test est un cliquet : tout composant qui affiche des données de santé du patient doit être marqué, hors périmètre (espace où la traduction
// n'est jamais activée), ou relu et rangé dans « DELEGATED » (il n'affiche rien lui-même : un composant marqué le fait pour lui, et le test le vérifie).
// Un composant nouveau et non classé fait échouer le test ; un composant marqué qui reste dans une liste aussi. La liste « PENDING » est vide : elle ne peut que rester vide.
// Marquer les données ne suffit pas pour la porte G1 : l'autorisation ARTCI pour le transfert vers Google reste à obtenir, et l'interrupteur
// NEXT_PUBLIC_ECARNET_TRANSLATE_PATIENT=false reste le secours.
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

/* Reste à marquer : vide depuis le 15/12/2026. Un composant de santé nouveau se marque tout de suite ou se range dans DELEGATED avec sa raison. */
const PENDING = [];

/* Relus le 15/12/2026 : ces composants n'affichent AUCUN texte de santé eux-mêmes, ils appellent le composant `to` qui l'affiche. Le test vérifie que
   `to` porte bien la marque ; si le composant relu est marqué un jour, il doit sortir d'ici. */
const DELEGATED = {
  "PatientAccessGrants.tsx": { to: "access/AccessHistory.tsx", reason: "noms, titres et établissements des professionnels : AccessWho ; le reste est du texte de l'application" },
  "PatientAgenda.tsx": { to: "AgendaEntries.tsx", reason: "prises de médicaments et rendez-vous : AgendaEntries ; les jours sont des dates mises en forme" },
  "PatientKpis.tsx": { to: "dashboard/DashboardCharts.tsx", reason: "chiffres, dates et libellés de l'application ; les valeurs mesurées sont tracées par MeasurementLine" },
  "PatientEmergencyCardSettingsClient.tsx": { to: "emergency-card/EmergencyCardVisual.tsx", reason: "la carte est dessinée par EmergencyCardVisual ; ce fichier n'affiche que le compteur de lectures du QR" },
};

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
  const unclassified = health.filter((file) => !MARK.test(file.source) && !OUT_OF_SCOPE.test(file.name) && !PENDING.includes(file.rel) && !(file.rel in DELEGATED)).map((file) => file.rel);
  assert.deepEqual(unclassified, [], `composants de santé sans « ne pas traduire », ni relus (DELEGATED), ni dans la liste : ${unclassified.join(", ")}`);
  const remaining = health.filter((file) => !MARK.test(file.source) && !OUT_OF_SCOPE.test(file.name)).length;
  t.diagnostic(`non marqués (relus et délégués) : ${remaining} composant(s) sur ${health.filter((file) => !OUT_OF_SCOPE.test(file.name)).length} dans l'espace patient et le partagé`);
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

test("un composant relu délègue à un composant marqué, et sort de la liste dès qu'il est marqué lui-même", () => {
  const byRel = new Map(files.map((file) => [file.rel, file]));
  for (const [rel, { to, reason }] of Object.entries(DELEGATED)) {
    assert.ok(reason.length > 20, `${rel} : la raison de la relecture manque`);
    assert.ok(byRel.has(rel) && HEALTH.test(byRel.get(rel).source), `${rel} : introuvable ou n'affiche plus de données de santé, à retirer de DELEGATED`);
    assert.doesNotMatch(byRel.get(rel).source, MARK, `${rel} est marqué : à retirer de DELEGATED`);
    assert.ok(byRel.has(to), `${rel} délègue à ${to}, introuvable`);
    assert.match(byRel.get(to).source, MARK, `${rel} délègue à ${to}, qui n'est pas marqué`);
  }
  assert.deepEqual(PENDING, [], "la liste « reste à marquer » doit rester vide");
});

test("les données de santé du patient sont marquées une par une dans les écrans du 15/12/2026", () => {
  const source = (rel) => files.find((file) => file.rel === rel).source;
  assert.match(source("PatientNotifications.tsx"), /<strong translate="no">\{item\.title\}<\/strong><p className="muted" translate="no">\{item\.body\}<\/p>/);
  assert.match(source("notifications/NotificationBell.tsx"), /<strong translate="no">\{notification\.title\}<\/strong>\{notification\.body && <p translate="no">/);
  assert.match(source("PatientReferralsClient.tsx"), /<h2 translate="no">\{item\.from_establishment_name\}/);
  assert.match(source("PatientReferralsClient.tsx"), /<NoTranslate>\{item\.reason_category\}<\/NoTranslate>/);
  assert.match(source("AgendaEntries.tsx"), /<strong translate="no">\{entry\.title\}<\/strong>/);
  assert.match(source("PatientToday.tsx"), /<strong translate="no">\{next\.reason/);
  assert.match(source("PatientHomeIdentity.tsx"), /<NoTranslate>\{profile\.phone\}<\/NoTranslate>/);
  assert.match(source("PatientHomeIdentity.tsx"), /<small className="dossier__details" translate="no">\{item\.details\}<\/small>/);
  assert.match(source("ProfileSummary.tsx"), /<dd translate="no">\{stat\.value/);
  assert.match(source("PatientShareQr.tsx"), /<NoTranslate>\{connected\}<\/NoTranslate>/);
  assert.match(source("ConsultationSealPanel.tsx"), /<dd translate="no">\{item\.professional_name\}<\/dd>/);
  assert.match(source("consultation/ConsultationValidation.tsx"), /<strong translate="no">\{item\.professional_name\}<\/strong>, le/);
  assert.match(source("consultation/ConsultationParts.tsx"), /<span translate="no">\{item\}<\/span>/);
  assert.equal((source("consultation/ConsultationParts.tsx").match(/<select [^>]*translate="no"/g) ?? []).length, 2, "listes des constantes et « Autre (préciser) »");
  assert.match(source("consultation/OrderPickers.tsx"), /<select translate="no" value=\{exam\.kind\}/);
  assert.match(source("prescription/PrescriptionViewer.tsx"), /<div className="rx-print" data-format=\{format\} translate="no">/);
  assert.match(source("dashboard/DashboardCharts.tsx"), /<div className="space-chart__plot" translate="no" role="img" aria-label=\{`\$\{selected\.label\}/);
  assert.match(source("access/AccessHistory.tsx"), /<strong translate="no">\{name\}<\/strong>/);
  for (const field of ["phone", "address", "coverage_provider", "coverage_number"]) {
    assert.match(source("PatientHealthSettingsClient.tsx"), new RegExp(`<input [^>]*translate="no"[^>]*value=\\{form\\.${field}\\}`), `PatientHealthSettingsClient : ${field}`);
  }
  for (const field of ["city", "address", "profession", "phone", "coverage_provider", "coverage_number"]) {
    assert.match(source("PatientIdentityFields.tsx"), new RegExp(`<input [^>]*translate="no"[^>]*value=\\{form\\.${field}\\}`), `PatientIdentityFields : ${field}`);
  }
});

test("les valeurs vides et les libellés qui entourent les données restent traduisibles", () => {
  const identity = files.find((file) => file.rel === "PatientHomeIdentity.tsx").source;
  assert.match(identity, /value: age \? <NoTranslate>\{age\}<\/NoTranslate> : "Non renseigné"/);
  assert.match(identity, /value: city \? <NoTranslate>\{city\}<\/NoTranslate> : "Non renseignée"/);
  const agenda = files.find((file) => file.rel === "AgendaEntries.tsx").source;
  assert.match(agenda, /<span className="badge">\{entry\.badge\}<\/span>/, "le badge « Validée » est un libellé de l'application");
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
