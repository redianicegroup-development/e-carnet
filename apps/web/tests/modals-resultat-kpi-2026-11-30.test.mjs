// 30/11/2026 : modal de résultat partagé (useOutcome), « Mes informations personnelles » pour tous les espaces, rubriques du carnet en pages,
// numéro d'ordre retiré, KPI des accueils dans la surveillance et l'administration, attestation limitée aux établissements qui ont consulté le patient.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const comp = (name) => read(`src/components/${name}.tsx`);

test("useOutcome : un seul fournisseur monté dans le layout, comme ConfirmProvider ; les résultats se mettent en file", () => {
  const provider = read("src/components/modal/OutcomeProvider.tsx");
  assert.match(provider, /export function OutcomeProvider/);
  assert.match(provider, /export function useOutcome\(\)/);
  assert.match(provider, /success: \(options\) => push\("success", options\)/);
  assert.match(provider, /error: \(options\) => push\("error", options\)/);
  assert.match(provider, /caught instanceof ApiError && caught\.message \? caught\.message : fallback/, "le message de l'API passe avant le texte de repli");
  assert.match(provider, /queueRef\.current = next/, "plusieurs résultats arrivant ensemble ne se perdent pas");
  assert.match(read("src/app/layout.tsx"), /<ConfirmProvider><OutcomeProvider>\{children\}<\/OutcomeProvider><\/ConfirmProvider>/);
});

test("signature et cachet : un modal de réussite ou d'échec à l'enregistrement, au retrait et pendant la consultation", () => {
  for (const name of ["ProfessionalCredentialsSettings", "ConsultationSeal", "EstablishmentSeals", "PrescriptionTemplateSettings", "EstablishmentProfileEditor", "ProfessionalConsultations"]) {
    const source = comp(name);
    assert.match(source, /useOutcome\(\)/, name);
    assert.match(source, /outcome\.success\(/, `${name} : modal de réussite`);
    assert.match(source, /outcome\.failure\(/, `${name} : modal d'échec`);
  }
  const settings = comp("ProfessionalCredentialsSettings");
  assert.match(settings, /Signature enregistrée/);
  assert.match(settings, /if \(onboarding\) onDone\?\.\(\)/, "en inscription la page avance : pas de modal de réussite");
});

test("numéro d'ordre : le champ disparaît des paramètres, de l'étape 3 et du dossier ; le paragraphe est dans un « i »", () => {
  const settings = comp("ProfessionalCredentialsSettings");
  assert.doesNotMatch(settings, /Numéro d’ordre professionnel déclaré/);
  assert.doesNotMatch(settings, /form\.append\("professional_identifier"/, "le numéro d'ordre n'est plus envoyé (le serveur le garde facultatif)");
  assert.match(settings, /<SectionIntro eyebrow=/);
  assert.doesNotMatch(settings, /Coordonnées du prescripteur/);
  assert.match(settings, /Signature et cachet/);
  assert.doesNotMatch(comp("ProfessionalStep3"), /setIdentifier/);
  assert.doesNotMatch(comp("ProfessionalDossier"), /Identifiant professionnel/);
});

test("QR temporaire : le paragraphe reformulé est dans un composant « i »", () => {
  const grants = comp("PatientAccessGrants");
  assert.match(grants, /<h2 id="qr-heading">Accès temporaire pour un professionnel <InfoTip/);
  assert.match(grants, /Ce QR n’est pas celui de votre carte virtuelle : il expire après 5 minutes/);
  assert.doesNotMatch(grants, /<p className="muted">Ce n’est pas le QR/);
});

test("Mes informations personnelles : patient (fusion santé), professionnel, laboratoire et établissement ; nom, prénom, date de naissance", () => {
  const shared = comp("PersonalInformationSettings");
  for (const field of ['name="first_name"', 'name="last_name"', 'name="birth_date"']) assert.ok(shared.includes(field), field);
  assert.match(shared, /\/api\/v1\/identity\/me\/profile\//);
  assert.match(shared, /\/api\/v1\/patient\/profile\//);
  assert.match(shared, /birthDateProblem/);
  const account = comp("AccountSettingsClient");
  assert.doesNotMatch(account, /id: "sante"/, "la rubrique santé est fusionnée");
  assert.match(account, /<PersonalInformationSettings account=\{account\}[\s\S]*? health birthRequired \/>/);
  assert.match(account, /asked === "sante" \? "personnel"/, "l'ancien lien ?section=sante mène à la rubrique fusionnée");
  for (const name of ["ProfessionalSettingsClient", "EstablishmentSettingsClient"]) {
    assert.match(comp(name), /id: "personnel", title: "Mes informations personnelles"/, name);
    assert.match(comp(name), /<PersonalInformationSettings/, name);
  }
});

test("Ce que je déclare : des tuiles qui ouvrent chacune leur page, plus de bloc pliable", () => {
  const carnet = comp("PatientCarnet");
  assert.doesNotMatch(carnet, /<CollapsibleSection/);
  assert.match(carnet, /<TileLink key=\{entry\.slug\} href=\{`\/patient\/carnet\/\$\{entry\.slug\}`\}/);
  // Les vaccins sont saisis par les agents de vaccination : plus de tuile ni de rubrique dans le carnet (décision du propriétaire, lot 3).
  for (const slug of ["carte", "declarations", "documents", "rappels", "suivi", "rendez-vous", "export"]) {
    assert.ok(existsSync(new URL(`src/app/patient/carnet/${slug}/page.tsx`, root)), slug);
    assert.match(read(`src/app/patient/carnet/${slug}/page.tsx`), new RegExp(`<PatientCarnet section="${slug}" />`));
  }
  assert.match(carnet, /router\.replace\(`\/patient\/carnet\//, "l'ancien lien ?ajouter= redirige vers la bonne page");
});

test("carte virtuelle : la grille ne laisse plus déborder le contenu, et la carte est petite sur ordinateur", () => {
  const css = read("src/components/emergency-card/emergency-card.css");
  assert.match(css, /\.ecard-wrap \.ecard \{ grid-template-rows: auto minmax\(min-content, 1fr\) auto; \}/);
  assert.match(css, /\.ecard-panel \.ecard-wrap, \.virtual-card \.ecard-wrap \{ max-width: min\(100%, 460px\); \}/);
  assert.match(css, /@container ecard \(max-width: 460px\)/);
});

test("attestation : seuls les établissements où le patient a été consulté, notifications à l'établissement", () => {
  assert.match(comp("PatientAttestations"), /item\.consultations/);
  const services = readFileSync(new URL("../api/apps/attestations/services.py", root), "utf8");
  assert.match(services, /def consultation_counts\(patient\)/);
  assert.match(services, /ATTESTATION_MIN_CONSULTATIONS/);
  assert.match(services, /a demandé l’attestation de ses déclarations/);
  assert.match(services, /a attesté les déclarations du patient/);
});

test("surveillance et administration : les mêmes KPI que les accueils, dans chaque onglet", () => {
  const ops = comp("AdminOperationsClient");
  assert.match(ops, /<KpiSection label="Indicateurs techniques">/);
  assert.match(ops, /<AreaCountChart data=\{latency\}/);
  assert.doesNotMatch(ops, /admin-metrics/);
  for (const name of ["AdminUsersClient", "AdminEstablishmentsClient", "AdminBillingClient", "AdminBannersClient", "AdminAuditJournal", "AdminPilotClient"]) {
    assert.match(comp(name), /<KpiSection label=/, name);
  }
  const page = read("src/app/admin/page.tsx");
  assert.doesNotMatch(page, /className="card admin-metric"/, "plus d'ancienne carte de chiffres dans la console");
  assert.ok((page.match(/<KpiSection label=/g) ?? []).length >= 4, "vue d'ensemble, fréquentation, retours, enquêtes");
  assert.match(comp("dashboard/SpaceKpis"), /onSelect\?: \(\) => void/, "une tuile peut servir de filtre");
  assert.match(comp("AdminUsersClient"), /onSelect=\{\(\) => setStatus\(value\)\}/);
});

test("boutons d'administration : modal de résultat pour pilote, bannières, facturation, comptes, établissements, incidents", () => {
  for (const name of ["AdminPilotClient", "AdminBannersClient", "AdminBillingClient", "AdminUsersClient", "AdminEstablishmentsClient", "AdminOperationsClient"]) {
    const source = comp(name);
    assert.match(source, /outcome\.success\(/, name);
    assert.match(source, /outcome\.failure\(/, name);
  }
});
