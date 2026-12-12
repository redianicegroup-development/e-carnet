// Audit A14 : les espaces connectés sont audités chaque semaine, en recette, avec des comptes de test, sans jamais attaquer la production.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

test("le workflow audite les trois espaces connectés, toutes les palettes, chaque semaine et à la demande", () => {
  const workflow = read(".github/workflows/accessibility-spaces.yml");
  assert.match(workflow, /cron: "0 5 \* \* 1"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /SPACES: patient,professionnel,etablissement/);
  assert.match(workflow, /A11Y_PALETTES: all/);
  assert.match(workflow, /node ops\/accessibility-wcag-audit\.mjs/);
});

test("les comptes de test viennent des secrets, l'adresse d'une variable, et sans réglage le travail s'arrête sans échouer", () => {
  const workflow = read(".github/workflows/accessibility-spaces.yml");
  for (const name of ["A11Y_PATIENT", "A11Y_PROFESSIONNEL", "A11Y_ETABLISSEMENT"]) assert.match(workflow, new RegExp(`${name}: \\$\\{\\{ secrets\\.${name} \\}\\}`));
  assert.match(workflow, /BASE_URL: \$\{\{ vars\.A11Y_BASE_URL \}\}/);
  assert.match(workflow, /run=false/);
  assert.match(workflow, /::notice::/);
  assert.doesNotMatch(workflow, /[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s$]{6,}/, "aucun identifiant de compte en clair");
  assert.match(workflow, /permissions:\n  contents: read/);
});

test("le script sait couvrir les espaces connectés et la CI publique renvoie vers ce workflow", () => {
  assert.match(read("ops/accessibility-wcag-audit.mjs"), /SPACES/);
  assert.match(read(".github/workflows/ci.yml"), /accessibility-spaces\.yml/);
});
