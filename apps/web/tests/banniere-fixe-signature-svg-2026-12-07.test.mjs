// Bannière fixée sous l'en-tête (fermable, revient à la connexion) et import de signature/cachet au format SVG.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { adAllowedOn, adIsClosed, closeAd, resetAdDismissal } from "../src/lib/ad-banner.ts";
import { num, token } from "./helpers/tokens.mjs";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

/* Imite le vrai Storage : les entrées sont des propriétés propres énumérables (Object.keys les liste), les méthodes non. */
function fakeSessionStorage() {
  const store = {};
  const methods = { getItem: (key) => (key in store ? store[key] : null), setItem: (key, value) => { store[key] = String(value); }, removeItem: (key) => { delete store[key]; } };
  for (const [name, fn] of Object.entries(methods)) Object.defineProperty(store, name, { value: fn, enumerable: false });
  globalThis.window = { sessionStorage: store };
  return store;
}

test("la bannière suit l'utilisateur d'un onglet à l'autre, sauf sur les pages de santé", () => {
  for (const path of ["/professionnel", "/professionnel/agenda", "/professionnel/parametres", "/professionnel/adressages", "/professionnel/etablissements"]) assert.equal(adAllowedOn("professional", path), true, path);
  for (const path of ["/professionnel/consultations", "/professionnel/patients", "/professionnel/patients/abc", "/professionnel/urgence", "/professionnel/acces", "/professionnel/consultations/"]) assert.equal(adAllowedOn("professional", path), false, path);
  assert.equal(adAllowedOn("patient", "/patient"), true);
  assert.equal(adAllowedOn("patient", "/patient/agenda"), true);
  for (const path of ["/patient/carnet", "/patient/carnet/carte", "/patient/carnet/vaccins", "/patient/consultations", "/patient/acces", "/patient/historique"]) assert.equal(adAllowedOn("patient", path), false, path);
  assert.equal(adAllowedOn("establishment", "/etablissement"), true);
  assert.equal(adAllowedOn("establishment", "/etablissement/medecins"), true);
  for (const path of ["/etablissement/dossiers", "/etablissement/urgences"]) assert.equal(adAllowedOn("establishment", path), false, path);
  assert.equal(adAllowedOn("laboratory", "/laboratoire"), true);
  for (const path of ["/laboratoire/depots", "/laboratoire/scanner"]) assert.equal(adAllowedOn("laboratory", path), false, path);
});

test("« patientele » n'est pas « patients » : un préfixe ne déborde pas sur une autre page", () => {
  assert.equal(adAllowedOn("professional", "/professionnel/patientele"), true);
  assert.equal(adAllowedOn("patient", "/patient/carnets-autres"), true);
});

test("la fermeture tient pour le compte, d'un onglet à l'autre, et s'efface à la déconnexion", () => {
  const data = fakeSessionStorage();
  assert.equal(adIsClosed("acc1"), false);
  closeAd("acc1");
  assert.equal(adIsClosed("acc1"), true);
  assert.equal(adIsClosed("acc2"), false, "un autre compte sur le même appareil revoit la publicité");
  closeAd("acc2");
  data["autre-cle"] = "x";
  resetAdDismissal();
  assert.equal(adIsClosed("acc1"), false);
  assert.equal(adIsClosed("acc2"), false);
  assert.equal(data["autre-cle"], "x", "seules les clés de la publicité sont effacées");
});

test("si le stockage est indisponible, rien ne casse", () => {
  globalThis.window = { get sessionStorage() { throw new Error("bloqué"); } };
  assert.equal(adIsClosed("acc1"), false);
  assert.doesNotThrow(() => closeAd("acc1"));
  assert.doesNotThrow(() => resetAdDismissal());
});

test("la bannière est montée une fois par la coquille, retirée des accueils, et réinitialisée à la déconnexion", () => {
  const shell = read("src/components/shell/SpaceShell.tsx");
  assert.match(shell, /<SpaceBanner space=\{space\} accountId=\{state\.account\.id\} \/>/);
  assert.match(shell, /resetAdDismissal\(\); \/\/ session perdue/);
  for (const file of ["PatientHome", "ProfessionalHome", "EstablishmentConsole", "LaboratoryHome"]) assert.doesNotMatch(read(`src/components/${file}.tsx`), /SpaceBanner/, `${file} ne monte plus la bannière`);
  assert.match(read("src/lib/logout.ts"), /resetAdDismissal\(\)/);
  const banner = read("src/components/SpaceBanner.tsx");
  assert.match(banner, /usePilotFeature\("ads"\)/);
  assert.match(banner, /aria-label="Fermer la publicité"/);
  assert.match(banner, /requested\.current/, "une seule demande d'API, même en changeant d'onglet");
});

test("le style colle la bannière sous l'en-tête et la masque comme lui en bas de page", () => {
  const css = read("src/components/ad-banner.css");
  const rule = css.match(/\.ad-dock \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /position: sticky/);
  assert.match(rule, /var\(--ad-dock-top, 0px\)/);
  assert.match(rule, /z-index: var\(--z-ad-dock\)/);
  assert.equal(num("var(--z-ad-dock)"), 34, "sous l'en-tête (35), sous la barre (40) et son voile (39)");
  assert.match(css, /html\[data-at-footer="true"\] \.ad-dock/);
  assert.match(css, /\.ad-dock__close::after \{ content: ""; position: absolute; inset: -6px; \}/, "zone de toucher élargie");
});

test("une signature ou un cachet au format SVG est converti en PNG transparent dans le navigateur", () => {
  const source = read("src/components/InkCapture.tsx");
  assert.match(source, /async function svgToPixels\(file: File\): Promise<Pixels>/);
  assert.match(source, /new DOMParser\(\)\.parseFromString\(await file\.text\(\), "image\/svg\+xml"\)/);
  assert.match(source, /URL\.revokeObjectURL\(url\)/);
  assert.match(source, /accept="image\/\*,\.svg,image\/svg\+xml"/);
  assert.match(source, /isSvgFile\(file\)/);
  assert.match(source, /takeSource\(await svgToPixels\(file\)\)/);
  assert.doesNotMatch(source, /innerHTML|dangerouslySetInnerHTML/, "le SVG n'est jamais inséré dans la page");
  // Audit 2026-12-09 : un SVG qui appelle une image externe « salit » le canevas ; le message technique du navigateur ne doit jamais être affiché.
  assert.match(source, /class SvgImportError extends Error \{\}/);
  assert.match(source, /catch \{ throw new SvgImportError\("Ce SVG fait appel à des fichiers extérieurs/);
  assert.match(source, /setError\(cause instanceof SvgImportError \? cause\.message : "Ce fichier SVG est illisible\."\)/);
  assert.doesNotMatch(source.slice(source.indexOf("async function svgToPixels"), source.indexOf("function pixelsToCanvas")), /new Error\(/, "aucune erreur brute dans l'import SVG");
  assert.match(read("src/components/ink-capture.css"), /\.ink-capture \.status\[role="alert"\] \{ color: var\(--danger\)/);
});
