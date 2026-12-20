// Bannière : bandeau fin 7:1 sur ordinateur (dès 920 px), 3:1 sur mobile, image mobile facultative.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

test("la bannière fixée est en 3:1 sur mobile et en 7:1 dès 920 px", () => {
  const css = read("src/components/ad-banner.css");
  assert.match(css, /\.ad-dock__frame \{[^}]*aspect-ratio: 3 \/ 1;/);
  assert.match(css, /@media \(min-width: 920px\) \{ \.ad-dock__frame \{ aspect-ratio: 7 \/ 1; \} \}/);
  assert.match(css, /\.ad-frame--desktop \{ aspect-ratio: 7 \/ 1; \}/, "l'aperçu ordinateur de la console est en 7:1");
  assert.match(css, /\.ad-frame--thumb\.ad-frame--wide \{ aspect-ratio: 7 \/ 1;/);
});

test("l'image servie change au même seuil que le rapport : mobile jusqu'à 919 px, ordinateur dès 920 px", () => {
  const source = read("src/components/SpaceBanner.tsx");
  assert.match(source, /<source media="\(max-width: 919px\)" srcSet=\{still \? stillUrl\(slide\.mobile_url\) : slide\.mobile_url\}/);
  assert.match(source, /width=\{2100\} height=\{300\}/);
  assert.doesNotMatch(source, /max-width: 640px/, "l'ancien seuil créerait un rapport 3:1 avec une image 7:1");
});

test("la console annonce 7:1 (2100 × 300 px) pour l'ordinateur, 3:1 pour le mobile, et envoie l'image mobile facultative", () => {
  const admin = read("src/components/AdminBannersClient.tsx");
  assert.match(admin, /const MIN_STILL = \{ w: 1400, h: 200 \}/);
  assert.match(admin, /const MIN_MOBILE = \{ w: 600, h: 200 \}/);
  assert.match(admin, /7:1 · 2100 × 300 px conseillé/);
  assert.match(admin, /Image mobile \(facultative\)/);
  assert.match(admin, /form\.append\("image_mobile", mobileFile\)/);
  assert.match(admin, /<BannerThumb src=\{item\.desktop_url\} wide \/>/);
  assert.match(admin, /Math\.abs\(natural\.w \/ natural\.h - 7\) < 0\.1/);
});
