// Audit A15, lot 4 (14/12/2026) : aucun texte de moins de 12 px dans les feuilles de style et les graphiques,
// et les liens du pied de page ont une zone tactile de 44 px. Les exceptions sont nommées, avec leur raison.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

function walk(dir, out = []) {
  for (const name of readdirSync(`${root}${dir}`)) {
    const rel = `${dir}/${name}`;
    if (statSync(`${root}${rel}`).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

// Exceptions : éléments qui ne sont pas du texte de lecture courante. Chacune est une décision à revoir, pas un oubli.
const EXCEPTIONS = [
  { file: "src/app/landing.css", selectors: [".lp-phone__screen", ".mk-avatar", ".mk-alert b", ".mk-stats span", ".mk-tabs span"],
    reason: "maquette de téléphone de la page d'accueil : image factice masquée aux lecteurs d'écran (aria-hidden), réduite d'un bloc" },
  { file: "src/components/emergency-card/emergency-card.css", selectors: [".ecard-wrap"],
    reason: "carte d'urgence au format carte bancaire, imprimée ou exportée en PNG : tailles à valider sur rendu réel avant de les changer" },
  { file: "src/components/prescription/prescription-sheet.css", selectors: null,
    reason: "feuille d'ordonnance mise à l'échelle d'un bloc (tailles en em) : à valider sur rendu A4 réel avant de les changer" },
];

const isException = (file, selector) =>
  EXCEPTIONS.some((e) => e.file === file && (e.selectors === null || e.selectors.some((s) => selector.includes(s))));

function smallDeclarations(file) {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
  const found = [];
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rule[1].trim();
    for (const d of rule[2].matchAll(/font-size:\s*([0-9]*\.?[0-9]+)(px|rem|em)\b/g)) {
      const px = Number(d[1]) * (d[2] === "px" ? 1 : 16);
      if (px < 12) found.push({ selector, value: d[0], px });
    }
  }
  return found;
}

test("aucune feuille de style ne déclare un texte de moins de 12 px, hors exceptions nommées", () => {
  const offenders = [];
  for (const file of walk("src").filter((f) => f.endsWith(".css"))) {
    for (const d of smallDeclarations(file)) {
      if (!isException(file, d.selector)) offenders.push(`${file} · ${d.selector.slice(0, 60)} · ${d.value} (${d.px} px)`);
    }
  }
  assert.deepEqual(offenders, [], `Textes sous 12 px non justifiés :\n${offenders.join("\n")}`);
});

test("chaque exception a sa raison et vise encore quelque chose (la liste ne grossit pas en silence)", () => {
  for (const e of EXCEPTIONS) {
    assert.ok(e.reason.length > 30, `${e.file} : raison trop courte`);
    const found = smallDeclarations(e.file).filter((d) => isException(e.file, d.selector));
    assert.ok(found.length > 0, `${e.file} : l'exception ne vise plus aucune déclaration, la retirer`);
  }
  assert.equal(EXCEPTIONS.length, 3, "ajouter une exception demande une décision, pas seulement une ligne de plus");
});

test("les graphiques n'impriment pas leurs graduations sous 12 px", () => {
  const offenders = [];
  for (const file of walk("src").filter((f) => /\.tsx?$/.test(f))) {
    const lines = read(file).split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/fontSize:\s*([0-9]+(?:\.[0-9]+)?)\b(?!\s*(?:rem|em))/g)) {
        if (Number(m[1]) < 12) offenders.push(`${file}:${i + 1} fontSize ${m[1]}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test("le lien « Aide » du pied d'espace et les liens du pied public ont une zone tactile de 44 px", () => {
  const globals = read("src/app/globals.css");
  const aide = globals.match(/\.space-footer a \{([^}]*)\}/);
  assert.ok(aide, "règle .space-footer a introuvable");
  assert.match(aide[1], /min-height:\s*44px/);
  assert.match(aide[1], /min-width:\s*44px/);
  assert.match(aide[1], /display:\s*inline-flex/, "un lien en ligne ignore min-height : il doit être inline-flex");

  const site = read("src/app/site-pages.css");
  for (const selector of [
    ".pub-footer nav a, .legal__others a",
    ".pub-footer__link-button",
    ".pub-footer__legal > a",
    ".pub-footer__legal .credit-reveal__link",
  ]) {
    const rules = site.split("\n").filter((l) => l.startsWith(`${selector} {`) || l.startsWith(`${selector},`) || l.includes(`, ${selector} {`));
    assert.ok(rules.length > 0, `${selector} : règle introuvable`);
    assert.ok(rules.some((l) => /min-height:\s*44px/.test(l)), `${selector} : zone tactile sous 44 px`);
  }
});
