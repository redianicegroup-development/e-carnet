// Cachet / signature : la validation doit rester visible et claire sur téléphone ; menu de l'avatar de la barre basse : page floutée derrière.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { num, token } from "./helpers/tokens.mjs";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

test("InkCapture ramène le panneau à l'écran à chaque étape (le pad s'ouvrait sous la ligne de flottaison)", () => {
  const source = read("src/components/InkCapture.tsx");
  assert.match(source, /function InkCaptureFlow\(/);
  assert.match(source, /onStep\?\.\(mode\)/);
  assert.match(source, /export function InkCapture\(props: Props\)/);
  assert.match(source, /scrollIntoView\(\{ block: "start"/);
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(source, /className="ink-capture-anchor"/);
});

test("les boutons de l'étape en cours restent collés en bas de la modale, et l'enveloppe garde la mise en page du récapitulatif", () => {
  const css = read("src/components/ink-capture.css");
  assert.match(css, /\.settings-modal \.ink-capture__actions \{ position: sticky; bottom: 0;/);
  assert.match(css, /\.seal-recap > \.ink-capture-anchor/);
  assert.match(css, /\.seal-field__ready/);
  assert.match(css, /\.settings-modal \.actions--sticky/);
  assert.match(css, /\.button--sticky-save/);
});

test("un cachet ou une signature choisi est signalé et « Enregistrer » reste à portée", () => {
  const credentials = read("src/components/ProfessionalCredentialsSettings.tsx");
  assert.match(credentials, /className=\{pending \? "seal-field__ready" : "muted"\}/);
  assert.match(credentials, /onUse=\{\(file\) => \{ onPick\(file\); onClose\(\); revealChoice\(\); \}\}/);
  assert.match(credentials, /draft\.changed \? "actions actions--sticky" : "actions"/);
  const editor = read("src/components/EstablishmentProfileEditor.tsx");
  assert.match(editor, /seals\.changed \? "button primary button--sticky-save"/);
});

test("le menu de l'avatar (dernier onglet de la barre basse) floute la page derrière lui, sans flouter la barre", () => {
  const sidebar = read("src/components/shell/AppSidebar.tsx");
  assert.match(sidebar, /import \{ createPortal \} from "react-dom"/);
  assert.match(sidebar, /createPortal\(<div ref=\{scrim\} className="sb__scrim" aria-hidden="true" onClick=\{\(\) => close\(\)\} \/>, document\.body\)/);
  assert.match(sidebar, /!scrim\.current\?\.contains\(target\)/);
  const css = read("src/components/shell/sidebar.css");
  const rule = css.match(/\.sb__scrim \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /z-index: var\(--z-nav-veil\)/);
  assert.equal(num("var(--z-nav-veil)"), 39);
  assert.match(rule, /backdrop-filter: blur\(6px\)/);
  assert.match(css, /@media \(min-width: 920px\) \{ \.sb__scrim \{ display: none; \} \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.sb__scrim \{ animation: none; \} \}/);
  assert.match(css, /\.sb \{ position: fixed; z-index: var\(--z-nav\);/);
  assert.equal(num("var(--z-nav)"), 40, "la barre reste au-dessus de son voile (39)");
});
