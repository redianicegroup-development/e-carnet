import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("journal d'audit sur mobile : une carte aérée, nom d'événement lisible, champs vides masqués", () => {
  const journal = read("src/components/AdminAuditJournal.tsx");
  assert.match(journal, /admin-table--audit/);
  assert.match(journal, /<wbr \/>/, "le nom de l'événement ne se coupe plus au milieu d'un mot");
  assert.match(journal, /is-empty/, "les champs vides (—) ne prennent pas de place sur mobile");
  assert.match(journal, /className="audit-detail"/, "un détail par ligne");
  const css = read("src/components/admin-audit.css");
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\); gap: 0; padding: 18px 18px 8px/, "une seule colonne : plus de champs écrasés côte à côte");
  assert.match(css, /grid-template-columns: 104px minmax\(0, 1fr\)/, "étiquette à gauche, valeur à droite");
  assert.match(css, /td\.is-empty \{ display: none; \}/);
  assert.match(css, /box-shadow: none; border-radius: 0/, "plus de cuvette enfoncée autour des cartes");
});

test("bannières : la vignette lit la route d'aperçu de la console et se replie proprement si l'image ne charge pas", () => {
  const banners = read("src/components/AdminBannersClient.tsx");
  assert.match(banners, /function BannerThumb/);
  assert.match(banners, /onError=\{\(\) => setFailed\(true\)\}/);
  assert.match(banners, /Aperçu indisponible/);
  assert.match(banners, /<BannerThumb src=\{item\.mobile_url\} \/>/);
  assert.match(read("src/components/ad-banner.css"), /\.ad-frame--thumb \{ width: 100%; max-width: 360px; \}/);
});
