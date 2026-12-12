// Pilotes de lancement du 29/11/2026 : le serveur envoie le niveau et les fonctions ouvertes dans /me, les écrans cachent le reste,
// l'onglet « Pilotage » de la console enregistre le niveau. Le serveur ferme aussi les fonctions (apps/api/apps/identity/pilot.py).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const api = (rel) => readFileSync(new URL(`../api/apps/identity/${rel}`, root), "utf8");
const pilot = await import("../src/lib/pilot.ts");

const state = (level, features) => ({ level, features });

test("pilotIsOpen : sans information de pilote tout reste ouvert, sinon seule la liste du serveur compte", () => {
  assert.equal(pilot.pilotIsOpen(undefined, "vaccinations"), true);
  assert.equal(pilot.pilotIsOpen(null, "billing"), true);
  assert.equal(pilot.pilotIsOpen({ level: 1 }, "billing"), true, "réponse d'une API plus ancienne : pas de liste, pas de verrou");
  assert.equal(pilot.pilotIsOpen(state(1, []), "vaccinations"), false);
  assert.equal(pilot.pilotIsOpen(state(2, ["vaccinations"]), "vaccinations"), true);
  assert.equal(pilot.pilotIsOpen(state(2, ["vaccinations"]), "billing"), false);
});

test("lockedFeatureForPath : une page d'une fonction fermée est reconnue, jamais une page voisine", () => {
  const one = state(1, []);
  assert.equal(pilot.lockedFeatureForPath("/patient/agenda", one), "appointments");
  assert.equal(pilot.lockedFeatureForPath("/patient/agenda/semaine", one), "appointments");
  assert.equal(pilot.lockedFeatureForPath("/patient/agenda-autre", one), null, "la frontière du préfixe est un « / »");
  assert.equal(pilot.lockedFeatureForPath("/patient/carnet", one), null);
  assert.equal(pilot.lockedFeatureForPath("/professionnel/urgence", one), "break_glass");
  assert.equal(pilot.lockedFeatureForPath("/laboratoire", one), "laboratory");
  assert.equal(pilot.lockedFeatureForPath("/patient/agenda", state(2, ["appointments"])), null, "ouverte : la page s'affiche");
  assert.equal(pilot.lockedFeatureForPath("/patient/agenda", null), null);
  assert.equal(pilot.lockedFeatureForPath(null, one), null);
});

test("chaque page verrouillable existe, et les fonctions du front sont exactement celles du serveur", () => {
  for (const { prefix } of pilot.PILOT_ROUTES) assert.ok(existsSync(new URL(`src/app${prefix}/page.tsx`, root)), `${prefix} : page introuvable`);
  const front = [...read("src/lib/pilot.ts").match(/export type PilotFeature =([\s\S]*?);/)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
  const server = [...api("pilot.py").matchAll(/Feature\("([a-z_]+)", ([123]),/g)].map((m) => m[1]).sort();
  assert.deepEqual(front, server, "le type PilotFeature et le catalogue FEATURES de pilot.py doivent rester identiques");
  assert.equal(front.length, 20);
  for (const { feature } of pilot.PILOT_ROUTES) assert.ok(front.includes(feature), `${feature} : fonction inconnue`);
});

test("le serveur envoie le pilote dans /me et la console le lit et l'enregistre", () => {
  assert.match(api("auth_views.py"), /"pilot": pilot_payload\(\)/);
  assert.match(api("urls.py"), /path\("admin\/pilot\/", AdminPilotView\.as_view\(\)/);
  assert.match(api("admin_pilot.py"), /permission_classes = \[IsSuperuserOnly\]/, "seul le superadministrateur règle le niveau");
  assert.match(api("admin_pilot.py"), /admin\.pilot\.level_changed/, "le changement est journalisé");
  const client = read("src/components/AdminPilotClient.tsx");
  assert.match(client, /\/api\/v1\/identity\/admin\/pilot\//);
  assert.match(client, /apiPatch<PilotData>\(ENDPOINT, \{ level: selected \}\)/);
  assert.match(client, /await confirm\(/, "on confirme avant d'enregistrer");
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /\{ id: "pilot", label: "Pilotage", short: "Pilotage", icon: "sliders" \}/);
  assert.match(page, /activeTab === "pilot" && <section id="admin-panel-pilot"[^>]*><AdminPilotClient \/>/);
});

test("le shell lit le pilote de /me et renvoie à l'accueil de l'espace quand la page est fermée", () => {
  const shell = read("src/components/shell/SpaceShell.tsx");
  assert.match(shell, /pilot\?: PilotState/);
  assert.match(shell, /lockedFeatureForPath\(pathname, state\.account\.pilot\)/);
  assert.match(shell, /pilotLock !== "laboratory" \? config\.home : null/);
  assert.match(shell, /!spaceRedirect && !pilotLock/, "rien d'une page fermée n'est rendu pendant la redirection");
});

test("chaque écran cache ses fonctions fermées avec le niveau de pilote", () => {
  const wiring = [
    ["PatientCarnet.tsx", /pilotOpen\("measurements"\) && <HealthMeasurements/],
    // « Mes vaccins » n'est plus une rubrique du carnet : la fonction se ferme dans l'historique (ligne suivante).
    ["PatientCarnet.tsx", /feature: "medication_reminders"/],
    ["PatientCarnet.tsx", /feature: "follow_up_plans"/],
    ["PatientCarnet.tsx", /feature: "appointments"/],
    ["PatientCarnet.tsx", /feature: "export"/],
    ["PatientHistory.tsx", /vaccines && <CollapsibleSection title="Mes vaccins"/],
    ["PatientHistory.tsx", /measures && <CollapsibleSection title="Mes mesures de santé"/],
    ["SpaceBanner.tsx", /usePilotFeature\("ads"\)/],
    // La publicité est montée une seule fois par la coquille des quatre espaces (fixée sous l'en-tête), plus dans chaque accueil.
    ["shell/SpaceShell.tsx", /<SpaceBanner space=\{space\} accountId=\{state\.account\.id\} \/>/],
    ["PatientKpis.tsx", /appointmentsOpen\s*\?\s*<KpiStat featured href="\/patient\/agenda"/],
    ["PatientConsultationFlow.tsx", /usePilotFeature\("guest_mode"\)/],
    ["AccountSettingsClient.tsx", /proches: "children"/],
    ["AccountSettingsClient.tsx", /"proches-de-confiance": "trusted_contacts"/],
    ["AccountSettingsClient.tsx", /"recapitulatif-acces": "access_summary"/],
    ["PatientEmergencyCardSettingsClient.tsx", /usePilotFeature\("emergency_card_public"\)/],
    ["PatientRepresentationsSettingsClient.tsx", /usePilotFeature\("representation_transfer"\)/],
    ["ProfessionalConsultations.tsx", /selectedGrant && pilotOpen\("appointments"\) && <div className="consult-rdv">/],
    ["ProfessionalConsultations.tsx", /pilotOpen\("laboratory"\) && <button/],
    ["ProfessionalConsultations.tsx", /pilotOpen\("guest_mode"\) && <CollapsibleSection title="Mode invité"/],
    ["ProfessionalConsultationTiles.tsx", /pilotOpen\("follow_up_plans"\)/],
    ["ProfessionalConsultationTiles.tsx", /pilotOpen\("vaccinations"\)/],
    ["ProfessionalToday.tsx", /agendaOpen && <Link href="\/professionnel\/agenda">/],
    ["ProfessionalSettingsClient.tsx", /pilotOpen\("nearby_establishments"\)/],
    ["EstablishmentSettingsClient.tsx", /pilotOpen\("billing"\)/],
    ["EstablishmentConsole.tsx", /pilotOpen\("laboratory"\) && <CollapsibleSection title="Laboratoires"/],
    ["EstablishmentConsole.tsx", /pilotOpen\("record_opening"\) && <CollapsibleSection title="Ouvertures récentes"/],
    ["EstablishmentConsole.tsx", /pilotOpen\("appointments"\) && <CollapsibleSection title="Rendez-vous"/],
    ["EstablishmentDashboard.tsx", /appointmentsOpen && <KpiStat icon="clock" label="Rendez-vous à venir"/],
    ["EstablishmentPatientRecords.tsx", /usePilotFeature\("record_opening"\)/],
  ];
  for (const [file, pattern] of wiring) assert.match(read(`src/components/${file}`), pattern, `${file} : ${pattern}`);
  const page = read("src/app/professionnel/consultations/page.tsx");
  assert.match(page, /<ProfessionalConsultations tiles=\{<ProfessionalConsultationTiles \/>\} \/>/);
});

test("le bouton « RDV » de la consultation existe côté écran et côté serveur", () => {
  assert.match(read("src/components/ProfessionalGiveAppointment.tsx"), /access-grants\/\$\{grantId\}\/appointments\//);
  const urls = readFileSync(new URL("../api/apps/care/urls.py", root), "utf8");
  assert.match(urls, /professional\/access-grants\/<uuid:grant_id>\/appointments\/", ProfessionalGiveAppointmentView/);
  assert.match(readFileSync(new URL("../api/apps/care/appointment_give.py", root), "utf8"), /require_scope\(grant, "preconsultation"\)/);
});

test("le « i » d'explication et sa feuille de style existent (le build Vercel du 29/11/2026 échouait sans eux)", () => {
  for (const file of ["src/components/ui/InfoTip.tsx", "src/components/ui/info-tip.css", "src/components/ProfessionalGiveAppointment.tsx"]) assert.ok(existsSync(new URL(file, root)), file);
  const tip = read("src/components/ui/InfoTip.tsx");
  assert.match(tip, /export function InfoTip/);
  assert.match(tip, /export function SectionIntro/);
  assert.match(tip, /createPortal/, "la bulle n'est ni décalée par une tuile ni coupée par un overflow");
});
