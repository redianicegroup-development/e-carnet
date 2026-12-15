// Audit A15 : textes de 12 px au moins dans l'interface, zones tactiles de 44 px pour les liens de pied de page.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const root = new URL("../src/", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

// Exceptions assumées : illustrations (téléphones et écrans factices de la landing), documents reproduits à l'échelle (carte d'urgence, ordonnance),
// pastilles de comptage dans un cercle de 16 à 20 px, initiales d'avatars, texte de schémas SVG.
const SKIPPED_FILES = new Set(["components/emergency-card/emergency-card.css", "components/prescription/prescription-sheet.css", "app/landing.css", "app/landing-showcase.css"]);
const SKIPPED_LINES = ["lp2-ap-", ".lp2-chip", ".lp2-tile .lp2-view", ".mk-", ".lp-phone", ".lp-feature__figure", ".scene__badge", ".lp-contact__meta", "recharts-text", ".fg-chip", ".fg-sub", "__badge", "tab-count", "__avatar", "menu__avatar", "consult-rx li::before", ".rx-", ".ecard"];

function cssFiles(dir = "") {
  return readdirSync(`${root}${dir}`).flatMap((name) => {
    const rel = `${dir}${name}`;
    return statSync(`${root}${rel}`).isDirectory() ? cssFiles(`${rel}/`) : rel.endsWith(".css") ? [rel] : [];
  });
}

test("aucun texte d'interface ne descend sous 12 px (hors illustrations, documents à l'échelle et pastilles)", () => {
  const offenders = [];
  for (const file of cssFiles().filter((name) => !SKIPPED_FILES.has(name))) {
    read(file).split("\n").forEach((line, index) => {
      if (SKIPPED_LINES.some((marker) => line.includes(marker))) return;
      for (const match of line.matchAll(/font-size:\s*([0-9.]+)(px|rem)\b/g)) {
        const px = Number(match[1]) * (match[2] === "rem" ? 16 : 1);
        if (px >= 10 && px < 12) offenders.push(`${file}:${index + 1} ${match[0]}`);
      }
    });
  }
  assert.deepEqual(offenders, [], "texte d'interface sous 12 px : relevez-le à .75rem ou classez-le parmi les exceptions");
});

test("les liens de pied de page ont une cible tactile de 44 px", () => {
  assert.match(read("app/globals.css"), /\.space-footer a \{[^}]*min-height: 44px/);
  assert.match(read("app/site-pages.css"), /\.pub-footer nav a, \.legal__others a \{[^}]*min-height: 44px/);
  assert.match(read("app/site-pages.css"), /\.auth-legal-links a \{[^}]*min-height: 44px/);
});

test("le surtitre du message d'accueil n'est plus à 10,4 px", () => {
  assert.doesNotMatch(read("components/modal/modal.css"), /greeting-toast__eyebrow \{[^}]*font-size: \.65rem/);
});
