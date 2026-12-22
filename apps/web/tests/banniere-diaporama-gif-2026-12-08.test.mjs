// Diaporama de bannières : autant que l'administrateur en publie, défilement toutes les 4 s, GIF animés conservés.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AD_MAX_SLIDES, AD_SLIDE_MS, AD_SWIPE_PX, AD_TAP_PX, adSlidesFrom, nextSlide, stillUrl, swipeStep } from "../src/lib/ad-banner.ts";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const slide = (n, extra = {}) => ({ id: `b${n}`, alt_text: `Offre ${n}`, link_url: `https://exemple.test/${n}`, label: "Sponsorisé", desktop_url: `/d${n}`, mobile_url: `/m${n}`, ...extra });

test("le défilement se fait toutes les 4 secondes, 8 bannières au plus", () => {
  assert.equal(AD_SLIDE_MS, 4000);
  assert.equal(AD_MAX_SLIDES, 8);
  assert.ok(AD_TAP_PX < AD_SWIPE_PX);
});

test("la réponse de l'API est lue au nouveau format (items) comme à l'ancien (une bannière à la racine)", () => {
  const several = adSlidesFrom({ ...slide(1), items: [slide(1), slide(2, { animated: true }), slide(3)] });
  assert.deepEqual(several.map((item) => item.id), ["b1", "b2", "b3"]);
  assert.equal(several[1].animated, true);
  assert.equal(several[0].animated, false);
  const legacy = adSlidesFrom(slide(1));
  assert.deepEqual(legacy.map((item) => item.id), ["b1"], "serveur pas encore à jour : une seule bannière, sans défilement");
  assert.deepEqual(adSlidesFrom(null), []);
  assert.deepEqual(adSlidesFrom(undefined), []);
  assert.deepEqual(adSlidesFrom("x"), []);
  assert.deepEqual(adSlidesFrom({ items: [] }), []);
});

test("les entrées invalides ou en double sont ignorées et le diaporama est plafonné", () => {
  const messy = adSlidesFrom({ items: [slide(1), { id: "x" }, null, 7, slide(1), slide(2, { alt_text: undefined, label: "" })] });
  assert.deepEqual(messy.map((item) => item.id), ["b1", "b2"]);
  assert.equal(messy[1].alt_text, "Bannière sponsorisée");
  assert.equal(messy[1].label, "Sponsorisé");
  const many = adSlidesFrom({ items: Array.from({ length: 12 }, (_, i) => slide(i + 1)) });
  assert.equal(many.length, AD_MAX_SLIDES);
});

test("la bannière suivante ou précédente se calcule en boucle", () => {
  assert.equal(nextSlide(0, 3), 1);
  assert.equal(nextSlide(2, 3), 0, "après la dernière, on revient à la première");
  assert.equal(nextSlide(0, 3, -1), 2, "avant la première, on passe à la dernière");
  assert.equal(nextSlide(5, 1), 0);
  assert.equal(nextSlide(0, 0), 0);
});

test("un glissement assez long change de bannière, un petit mouvement non ; gauche = suivante", () => {
  assert.equal(swipeStep(-AD_SWIPE_PX), 1);
  assert.equal(swipeStep(-200), 1);
  assert.equal(swipeStep(AD_SWIPE_PX), -1);
  assert.equal(swipeStep(AD_SWIPE_PX - 1), 0);
  assert.equal(swipeStep(-(AD_SWIPE_PX - 1)), 0);
  assert.equal(swipeStep(0), 0);
});

test("l'image fixe d'un GIF se demande avec ?still=1", () => {
  assert.equal(stillUrl("/api/v1/advertising/banners/abc/image/mobile/"), "/api/v1/advertising/banners/abc/image/mobile/?still=1");
  assert.equal(stillUrl("/x?a=1"), "/x?a=1&still=1");
});

test("le composant défile, s'arrête quand il faut, respecte « moins d'animations » et compte chaque affichage", () => {
  const source = read("src/components/SpaceBanner.tsx");
  assert.match(source, /window\.setTimeout\(\(\) => show\(nextSlide\(index, slides\.length\)\), AD_SLIDE_MS\)/);
  assert.match(source, /const paused = hovered \|\| focused \|\| drag !== null \|\| hidden;/);
  assert.match(source, /const playing = shown && slides\.length > 1 && !paused && !reduced;/);
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(source, /still = reduced && slide\.animated/);
  assert.match(source, /\/api\/v1\/advertising\/banners\/\$\{slide\.id\}\/impression\//);
  assert.match(source, /counted\.current = new Set\(list\.slice\(0, 1\)/, "la première est comptée par le serveur, pas deux fois");
  assert.match(source, /if \(moved\.current\) \{ event\.preventDefault\(\)/, "un glissement n'est pas un clic");
  assert.match(source, /aria-roledescription="diapositive"/);
  assert.match(source, /aria-label=\{`Bannière \$\{position \+ 1\} sur \$\{slides\.length\}`\}/);
  assert.match(source, /<img src=\{still \? stillUrl\(slide\.desktop_url\) : slide\.desktop_url\}/, "un simple <img> : le GIF est servi en WebP animé");
  assert.doesNotMatch(source, /innerHTML|dangerouslySetInnerHTML/);
});

test("le style fait défiler une piste horizontale, balayable, avec pastilles", () => {
  const css = read("src/components/ad-banner.css");
  assert.match(css, /\.ad-dock__track \{[^}]*display: flex;[^}]*transition: transform var\(--motion-reveal\)/);
  assert.match(css, /\.ad-dock__viewport \{[^}]*touch-action: pan-y/);
  assert.match(css, /\.ad-dock__slide \{ flex: 0 0 100%/);
  assert.match(css, /\.ad-dock__dot\[aria-current="true"\]::before/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.ad-dock, \.ad-dock__track/);
});

test("la console admin annonce que le GIF reste animé, avec ses seuils, et signale l'image fixe de repli", () => {
  const admin = read("src/components/AdminBannersClient.tsx");
  assert.doesNotMatch(admin, /seule la première image est conservée/);
  assert.match(admin, /GIF animé : l’animation est conservée/);
  assert.match(admin, /const MIN_ANIMATED = \{ w: 800, h: 80 \}/);
  assert.match(admin, /item\.animated && <> <span className="badge declared">Animée<\/span><\/>/);
  assert.match(admin, /created\.notice\?\.includes\("image fixe"\) \? "Bannière publiée en image fixe" : "Bannière publiée"/);
  assert.match(admin, /elles défilent ensemble, toutes les 4 secondes/);
});
