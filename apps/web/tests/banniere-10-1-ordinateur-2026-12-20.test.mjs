// Bannière : bandeau très fin 10:1 sur ordinateur (dès 920 px), 3:1 sur mobile, deux images obligatoires.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { num, token } from "./helpers/tokens.mjs";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

test("la bannière fixée est en 3:1 sur mobile et en 10:1 dès 920 px", () => {
  const css = read("src/components/ad-banner.css");
  assert.match(css, /\.ad-dock__frame \{[^}]*aspect-ratio: var\(--ad-ratio-mobile\);/);
  assert.equal(token("--ad-ratio-mobile"), "3 / 1");
  assert.equal(token("--ad-ratio-desktop"), "10 / 1");
  assert.match(css, /@media \(min-width: 920px\) \{ \.ad-dock__frame \{ aspect-ratio: var\(--ad-ratio-desktop\); \} \}/);
  assert.match(css, /\.ad-frame--desktop \{ aspect-ratio: var\(--ad-ratio-desktop\); \}/, "l'aperçu ordinateur de la console est en 10:1");
  assert.match(css, /\.ad-frame--thumb\.ad-frame--wide \{ aspect-ratio: var\(--ad-ratio-desktop\);/);
  assert.doesNotMatch(css, /7 \/ 1/, "plus aucune trace de l'ancien format");
});

test("l'image servie change au même seuil que le rapport : mobile jusqu'à 919 px, ordinateur dès 920 px", () => {
  const source = read("src/components/SpaceBanner.tsx");
  assert.match(source, /<source media="\(max-width: 919px\)" srcSet=\{still \? stillUrl\(slide\.mobile_url\) : slide\.mobile_url\}/);
  assert.match(source, /width=\{2400\} height=\{240\}/);
  assert.doesNotMatch(source, /max-width: 640px/);
});

test("la console exige les deux images : ordinateur 10:1 (2400 × 240 px) et mobile 3:1 (750 × 250 px)", () => {
  const admin = read("src/components/AdminBannersClient.tsx");
  assert.match(admin, /const MIN_STILL = \{ w: 1600, h: 160 \}/);
  assert.match(admin, /const MIN_MOBILE = \{ w: 600, h: 200 \}/);
  assert.match(admin, /10:1 · 2400 × 240 px conseillé/);
  assert.match(admin, /3:1 · 750 × 250 px conseillé/);
  assert.doesNotMatch(admin, /facultative/, "l'image mobile n'est plus facultative");
  assert.match(admin, /if \(!mobileFile\) \{ setError\("Importez aussi l’image mobile de la bannière\."\)/);
  assert.match(admin, /form\.append\("image_mobile", mobileUpload\)/);
  assert.match(admin, /disabled=\{busy \|\| !file \|\| !mobileFile\}/);
  assert.match(admin, /<BannerThumb src=\{item\.desktop_url\} wide \/>/);
  assert.match(admin, /Math\.abs\(natural\.w \/ natural\.h - 10\) < 0\.15/);
});

test("la console a un bouton « i » accessible qui déplie le tableau des formats à uploader", () => {
  const admin = read("src/components/AdminBannersClient.tsx");
  assert.match(admin, /className="ad-info" title="Les formats à uploader" aria-label="Les formats à uploader"/);
  assert.match(admin, /aria-expanded=\{formatsOpen\} aria-controls="ad-formats"/);
  assert.match(admin, /event\.key === "Escape"\) setFormatsOpen\(false\)/);
  for (const text of ["PC \\(dès 920 px\\)", "Mobile \\(sous 920 px\\)", "Rapport", "Image idéale", "GIF animé, minimum", "2400 × 240 px", "750 × 250 px", "1600 × 160 px", "600 × 200 px", "800 × 80 px", "450 × 150 px"]) {
    assert.match(admin, new RegExp(text), text);
  }
  assert.match(read("src/components/ad-banner.css"), /\.ad-info \{[^}]*min-width: 28px/);
});
