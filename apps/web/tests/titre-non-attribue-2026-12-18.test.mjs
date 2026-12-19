// Audit N7 : plus aucun écran ni enregistrement n'attribue « Médecin » d'office à un professionnel.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("le formulaire d'inscription n'affiche plus une profession « Médecin » verrouillée", () => {
  const source = read("src/components/ProfessionalOnboarding.tsx");
  assert.doesNotMatch(source, /<select value="Médecin"/);
  assert.doesNotMatch(source, /<option value="Médecin">/);
  assert.match(source, /Spécialité \/ rôle déclaré/, "la déclaration de la personne reste le seul champ");
});

test("aucun écran ne remplace un nom absent par « Médecin »", () => {
  for (const file of ["EstablishmentDashboard.tsx", "EstablishmentConsole.tsx"]) {
    assert.doesNotMatch(read(`src/components/${file}`), /professional_name \|\| "Médecin"/, file);
  }
});

test("un titre vide s'affiche « Non renseignée » côté professionnel, sans virgule orpheline côté patient", () => {
  assert.match(read("src/components/ProfessionalDossier.tsx"), /professional_title \|\| "Non renseignée"/);
  assert.match(read("src/components/ProfessionalSettingsClient.tsx"), /professional_title \|\| "Non renseignée"/);
  const attestations = read("src/components/PatientAttestations.tsx");
  assert.match(attestations, /\[share\.attestation\.professional_name, share\.attestation\.professional_title\]\.filter\(Boolean\)\.join\(", "\)/);
  assert.doesNotMatch(attestations, /professional_name\}, \{share\.attestation\.professional_title\}/);
});
