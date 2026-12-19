// Audit N10 (WCAG 2.4.1, niveau A) : les trois espaces connectés ont un lien « Aller au contenu » avant la navigation ; le défilement animé respecte le mouvement réduit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const shell = read("src/components/shell/SpaceShell.tsx");
const globals = read("src/app/globals.css");

test("espaces connectés : le lien d'évitement précède la navigation et vise le contenu principal", () => {
  const link = shell.indexOf('<a className="skip-link" href="#contenu">Aller au contenu</a>');
  const nav = shell.indexOf("<AppSidebar");
  assert.ok(link > 0, "lien « Aller au contenu » absent de SpaceShell");
  assert.ok(link < nav, "le lien doit venir avant la navigation latérale");
  assert.match(shell, /<main className="space-main" id="contenu" tabIndex=\{-1\}>/, "la cible du lien doit pouvoir recevoir le focus");
});

test("les quatre espaces connectés passent par SpaceShell, donc par le lien d'évitement", () => {
  for (const [dir, space] of [["patient", "patient"], ["professionnel", "professional"], ["etablissement", "establishment"], ["laboratoire", "laboratory"]]) {
    assert.match(read(`src/app/${dir}/layout.tsx`), new RegExp(`<SpaceShell space="${space}">`), `${dir} doit utiliser SpaceShell`);
  }
});

test("le défilement lissé n'existe que sous « mouvement non réduit »", () => {
  const withoutGuard = globals.replace(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*\{[^}]*\}[^}]*\}/g, "");
  assert.doesNotMatch(withoutGuard, /scroll-behavior:\s*smooth/, "scroll-behavior: smooth hors règle prefers-reduced-motion: no-preference");
  assert.match(globals, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*html\s*\{\s*scroll-behavior:\s*smooth;?\s*\}\s*\}/);
});
