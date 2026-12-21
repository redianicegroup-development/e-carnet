// DS-CDC v1.1 : les règles du design system sont vérifiées sur tout le CSS de l'application, pour qu'elles ne régressent pas.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tokensCss } from "./helpers/tokens.mjs";

const src = new URL("../src/", import.meta.url).pathname;
const walk = (dir) => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
const cssFiles = walk(src).filter((file) => file.endsWith(".css"));
const read = (file) => readFileSync(file, "utf8");
// Pages marketing, documents imprimables et dessins de personnages : identité propre, documentée dans le design system (§11).
const EXEMPT = ["landing", "emergency-card", "prescription-sheet", "cookie-consent", "goo.css", "welcome-character", "illustration"];
const appCss = cssFiles.filter((file) => !EXEMPT.some((word) => file.includes(word)));

test("les tokens de forme, de mouvement, de couches et de bannière existent", () => {
  for (const name of ["--r-xs", "--r-sm", "--r-field", "--r-ctrl", "--r-md", "--r-panel", "--r-lg", "--r-xl", "--r-pill", "--motion-fast", "--motion-base", "--motion-slow", "--motion-reveal", "--motion-morph", "--ease-out", "--fs-h1", "--fs-h2", "--ad-ratio-desktop", "--ad-ratio-mobile", "--z-nav", "--z-modal", "--z-network"]) {
    assert.match(tokensCss, new RegExp(`${name}:`), name);
  }
});

test("chaque token --r-*, --motion-*, --ease-*, --z-* utilisé dans un CSS est défini", () => {
  const defined = new Set([...tokensCss.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
  const missing = new Set();
  for (const file of cssFiles) for (const match of read(file).matchAll(/var\((--(?:r-|motion-|ease-|z-|ad-ratio-)[\w-]*)[,)]/g)) if (!defined.has(match[1])) missing.add(`${match[1]} (${file.replace(src, "")})`);
  assert.deepEqual([...missing], []);
});

test("aucune taille de texte en px : le texte suit la taille choisie (100 / 115 / 130 %) et celle du navigateur", () => {
  const found = [];
  for (const file of cssFiles) read(file).split("\n").forEach((line, index) => { if (/font-size:\s*\d+(\.\d+)?px/.test(line) || /\bfont:\s*(?:[a-z0-9]+\s+)*\d+(\.\d+)?px/.test(line)) found.push(`${file.replace(src, "")}:${index + 1}`); });
  assert.deepEqual(found, []);
});

test("les rayons récurrents passent par un token (6, 10, 12, 14, 16, 18, 22, 26 px et pilule)", () => {
  const found = [];
  for (const file of appCss) read(file).split("\n").forEach((line, index) => { if (/border-radius:\s*(6|10|12|14|16|18|22|26|999)px\s*(!important)?\s*(;|\})/.test(line)) found.push(`${file.replace(src, "")}:${index + 1}`); });
  assert.deepEqual(found, []);
});

test("une seule rupture de structure : 920 px (plus de 900 / 901 px dans les styles partagés)", () => {
  assert.doesNotMatch(read(join(src, "app/globals.css")), /\((?:max-width: 900px|min-width: 901px)\)/);
});

test("le focus clavier n'est jamais signalé par la seule couleur de fond", () => {
  assert.match(read(join(src, "components/patient-profiles.css")), /\.profile-menu__item:focus-visible \{ outline: 3px solid var\(--focus\)/);
  assert.match(read(join(src, "app/carnet-skin.css")), /\.sb__menu-item:focus-visible \{ box-shadow: inset 0 0 0 2\.5px/);
});

test("l'état « chargement » des boutons existe (aria-busy ou .is-loading) et garde le libellé pour les lecteurs d'écran", () => {
  const css = read(join(src, "app/globals.css"));
  assert.match(css, /\.button\[aria-busy="true"\], \.button\.is-loading \{ position: relative; color: transparent; pointer-events: none; \}/);
  assert.match(css, /@keyframes button-spin/);
});

test("les statuts de facturation et la bannière utilisent les tokens de statut et de marque, pas des couleurs en dur", () => {
  const billing = read(join(src, "components/billing.css"));
  assert.match(billing, /\.billing__notice--danger \{ background: var\(--status-contested-bg\); color: var\(--status-contested-fg\); border-color: var\(--danger\);/);
  const banner = read(join(src, "components/ad-banner.css")).replace(/var\(--[\w-]+\s*,\s*[^)]*\)/g, "");
  assert.doesNotMatch(banner, /#(?:FFE3B3|1E3A34|FFF7E6|3B826C)\b/i);
});

test("un seul rayon entre 18 et 22 px : plus de border-radius: 20px (fenêtres et bandeaux → 22 px, blocs, menus et logos → 18 px)", () => {
  const found = [];
  for (const file of cssFiles) read(file).split("\n").forEach((line, index) => { if (/border-radius:[^;}]*\b20px/.test(line)) found.push(`${file.replace(src, "")}:${index + 1}`); });
  assert.deepEqual(found, []);
});

test("un seul style de titre de page : --fs-h1 (1.75rem, Sora 600) pour les habillages comme pour le h1 de base", () => {
  assert.match(tokensCss, /--fs-h1: 1\.75rem;/);
  assert.match(tokensCss, /--fs-h2: 1\.05rem;/);
  assert.doesNotMatch(tokensCss, /--fs-h1-fluid|--fs-h2-base/);
  const globals = read(join(src, "app/globals.css"));
  assert.match(globals, /^h1 \{ font-size: var\(--fs-h1\); line-height: 1\.15; font-weight: 600;/m);
  assert.match(globals, /^h2 \{[^}]*font-size: var\(--fs-h2\);/m);
  for (const file of cssFiles) assert.doesNotMatch(read(file), /--fs-h1-fluid|--fs-h2-base/, file);
});

test("les durées passent par l'échelle à 5 niveaux (.15 / .2 / .35 / .5 / .7 s) ; seuls les micro-retours ≤ .1 s, 0 s et les séquences ≥ .8 s restent littérales", () => {
  assert.match(tokensCss, /--motion-fast: \.15s; --motion-base: \.2s; --motion-slow: \.35s; --motion-reveal: \.5s; --motion-morph: \.7s;/);
  const TIME = /^(\d*\.?\d+)(m?s)$/;
  const parts = (text, sep) => { const out = []; let depth = 0, cur = ""; for (const ch of text) { if (ch === "(") depth++; if (ch === ")") depth--; if (depth === 0 && (sep === "," ? ch === "," : /\s/.test(ch))) { if (cur) out.push(cur); cur = ""; } else cur += ch; } if (cur) out.push(cur); return out; };
  const off = [];
  for (const file of appCss) for (const match of read(file).matchAll(/(?<![\w-])(transition|animation):\s*([^;{}]+)/g)) {
    if (match[1] === "animation" && /infinite/.test(match[2])) continue;
    for (const item of parts(match[2], ",")) {
      const first = parts(item, " ").find((word) => TIME.test(word));
      if (!first) continue;
      const [, value, unit] = TIME.exec(first);
      const seconds = unit === "ms" ? Number(value) / 1000 : Number(value);
      if (seconds > 0.1 && seconds < 0.8) off.push(`${file.replace(src, "")}: ${first}`);
    }
  }
  assert.deepEqual(off, []);
});
