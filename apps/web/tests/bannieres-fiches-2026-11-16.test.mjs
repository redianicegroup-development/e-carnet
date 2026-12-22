import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("« Mes consultations » (patient) et « Mes rattachements » (professionnel) sont toujours dépliés ; le professionnel n'a plus d'historique « Mes consultations »", () => {
  assert.match(read("components/ui/CollapsibleSection.tsx"), /alwaysOpen/);
  assert.match(read("components/PatientHistory.tsx"), /title="Mes consultations" solo alwaysOpen/);
  assert.match(read("components/ProfessionalAccess.tsx"), /title="Mes rattachements" alwaysOpen/);
  assert.doesNotMatch(read("components/ProfessionalConsultations.tsx"), /title="Mes consultations"/, "25/11/2026 : retiré de l'espace professionnel");
  const section = read("components/ui/CollapsibleSection.tsx");
  const staticBranch = section.slice(section.indexOf("if (alwaysOpen)"), section.indexOf("<section className=\"card carnet-accordion\" data-open={open}"));
  assert.doesNotMatch(staticBranch, /<button/, "une section toujours dépliée n'a pas de bouton");
});

test("photos et logos sont ronds et ouvrent une fiche en lecture seule", () => {
  assert.match(read("components/establishment-logo.css"), /\.establishment-logo \{[^}]*border-radius: 50%/);
  // 19/11/2026 : les listes sont des grilles de photos (composant « Profil ») ; un toucher ouvre la fiche.
  assert.match(read("components/ProfessionalRecentPatients.tsx"), /<ProfileGrid label="Patients reçus récemment">[\s\S]*<Profile key=[^>]*\{\.\.\.profile\}>/);
  assert.match(read("components/ProfessionalGrantDetail.tsx"), /className="request-row__avatars"/);
  assert.match(read("components/ProfessionalAccessGrants.tsx"), /<Profile key=\{item\.id\} \{\.\.\.base\}/);
  assert.match(read("components/ProfessionalAccess.tsx"), /<ProfileGrid label="Mes rattachements">[\s\S]*membershipProfile\(membership/);
  const patientDetail = read("components/ProfessionalPatientDetail.tsx");
  assert.match(patientDetail, /ne donne aucun accès au carnet/);
  assert.doesNotMatch(patientDetail, /allerg|vaccin|diagnos|ordonnance/i, "aucune donnée médicale dans la fiche patient reçu");
});

test("la bannière est montée une seule fois par la coquille des espaces, jamais sur les pages de santé, avec la mention Sponsorisé et sans ciblage", () => {
  // Audit A13 : depuis le refactor de la coquille commune, aucun accueil ne monte la bannière lui-même ; SpaceShell la monte pour les quatre espaces
  // et lib/ad-banner.ts (adAllowedOn + HEALTH_PAGES) l'écarte des pages de santé.
  assert.match(read("components/shell/SpaceShell.tsx"), /<SpaceBanner space=\{space\} accountId=\{state\.account\.id\} \/>/);
  assert.match(read("lib/ad-banner.ts"), /HEALTH_PAGES: Record<SpaceId, readonly string\[\]>/);
  assert.match(read("components/SpaceBanner.tsx"), /adAllowedOn\(space, pathname \?\? ""\)/);
  for (const home of ["PatientHome", "ProfessionalHome", "EstablishmentConsole", "LaboratoryHome"]) {
    assert.doesNotMatch(read(`components/${home}.tsx`), /<SpaceBanner/, `${home} ne monte plus la bannière lui-même`);
  }
  for (const medical of ["PatientCarnet", "PatientConsultations", "PatientHistory", "ProfessionalConsultations", "PatientEmergencyCard", "ProfessionalPatientDetail", "ProfessionalPatients"]) {
    try { assert.doesNotMatch(read(`components/${medical}.tsx`), /SpaceBanner/, `${medical} ne doit jamais afficher de bannière`); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
  }
  assert.throws(() => read("components/PatientBanner.tsx"), /ENOENT/, "PatientBanner est remplacé par SpaceBanner");
  const banner = read("components/SpaceBanner.tsx");
  assert.match(banner, /rel="noopener noreferrer sponsored"/);
  assert.match(banner, /n’utilise pas vos données de santé/);
  assert.match(banner, /usePilotFeature\("ads"\)/, "la bannière reste branchée sur le pilote (fonction « ads », ouverte dès le pilote 1)");
});

test("la console n'a plus de texte alternatif ni de lien : l'image suffit, avec une vraie zone de dépôt, le format 10:1 sur ordinateur et 3:1 sur mobile", () => {
  const admin = read("components/AdminBannersClient.tsx");
  assert.doesNotMatch(admin, /Texte alternatif|Lien \(facultatif|alt_text|link_url/);
  assert.match(admin, /className="ad-drop"/);
  assert.match(admin, /onDrop=\{drop\}/);
  assert.match(admin, /image\/gif/);
  assert.match(admin, /10:1/);
  assert.match(admin, /3:1/);
  assert.match(admin, /30 Mo au plus/);
  assert.match(read("app/admin/page.tsx"), /AdminBannersClient/);
});
