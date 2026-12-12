// Audit A11 : la traduction Google n'est permise que sur une liste blanche de pages, avec un consentement qui cite les données de santé.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TRANSLATABLE_PUBLIC_PATHS, translationAllowedOnPath } from "../src/lib/language.ts";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

test("les pages publiques d'information et l'espace patient peuvent être traduits", () => {
  for (const path of ["/", "/aide", "/connexion", "/inscription", "/cgu", "/confidentialite", "/onboarding/securite", "/patient", "/patient/carnet", "/patient/carnet/carte/", "/aide?x=1#patient"]) {
    assert.equal(translationAllowedOnPath(path, true), true, path);
  }
});

test("les espaces des professionnels et de l'équipe, la carte d'urgence publique et toute page inconnue ne sont jamais traduits", () => {
  for (const path of ["/professionnel", "/professionnel/consultations", "/etablissement/dossiers", "/admin", "/staff", "/laboratoire", "/surveillance", "/urgence/ABC.1.sig", "/v1/x", "/page-inconnue", "/patientx", "/aidemoi"]) {
    assert.equal(translationAllowedOnPath(path, true), false, path);
  }
  assert.equal(translationAllowedOnPath("", true), true); // chemin vide = accueil
});

test("l'interrupteur coupe l'espace patient d'un coup sans toucher aux pages publiques", () => {
  assert.equal(translationAllowedOnPath("/patient/carnet", false), false);
  assert.equal(translationAllowedOnPath("/aide", false), true);
});

test("la liste blanche ne contient ni espace connecté ni carte d'urgence", () => {
  assert.ok(TRANSLATABLE_PUBLIC_PATHS.length > 5);
  for (const path of TRANSLATABLE_PUBLIC_PATHS) assert.doesNotMatch(path, /professionnel|etablissement|admin|staff|laboratoire|surveillance|urgence|patient/);
});

test("le chargement du traducteur exige l'accord ET une page autorisée, et recharge si on quitte une page traduite", () => {
  const boot = read("src/components/app/GoogleTranslateBootstrap.tsx");
  assert.match(boot, /translationAllowedOnPath\(pathname\) && hasTranslateConsent\(\)/);
  assert.match(boot, /window\.location\.reload\(\)/);
  assert.match(boot, /\[pathname\]\);/);
});

test("le consentement est versionné et son texte cite l'étranger et les informations de santé", () => {
  const language = read("src/lib/language.ts");
  assert.match(language, /TRANSLATE_CONSENT_VERSION = "2"/);
  const settings = read("src/components/app/LanguageSettings.tsx");
  assert.match(settings, /hors de la Côte d’Ivoire/);
  assert.match(settings, /informations de santé/);
  assert.match(settings, /hasTranslateConsent\(\)\)\) \|\| busy\) return/);
});

test("le choix de langue disparaît des paramètres hors des pages autorisées", () => {
  const group = read("src/components/app/AppSettingsGroup.tsx");
  assert.match(group, /translationAllowedOnPath\(usePathname\(\)\)/);
  assert.match(group, /languageAvailable \?/);
});

test("les valeurs de santé de la carte d'urgence et du carnet sont marquées « ne pas traduire »", () => {
  const card = read("src/components/emergency-card/EmergencyCardVisual.tsx");
  for (const label of ["Groupe sanguin", "Ville", "Taille déclarée", "Poids déclaré", "Allergies", "Traitements"]) {
    assert.match(card, new RegExp(`<dt>${label}</dt><dd translate="no">`), label);
  }
  assert.match(card, /ecard__name\$\{name \? "" : " is-empty"\}`\} translate="no"/);
  assert.match(read("src/components/PatientCarnet.tsx"), /declaration__label" translate="no"/);
  assert.match(read("src/components/PatientConsultations.tsx"), /<h3 translate="no">\{item\.reason/);
  assert.match(read("src/components/PatientAppointments.tsx"), /<strong translate="no">\{item\.reason\}/);
});
