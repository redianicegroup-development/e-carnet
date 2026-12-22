// Bannière : toute image est acceptée ; elle est allégée dans le navigateur (limite d'hébergement de 4,5 Mo) puis recadrée en 10:1 et 3:1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { UPLOAD_BUDGET_BYTES, isAnimatedImage, uploadSize } from "../src/lib/banner-image.ts";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("les grandes images sont réduites à la taille utile, les petites ne sont pas agrandies", () => {
  assert.deepEqual(uploadSize(4800, 1600, 10, 2400), { width: 2400, height: 800 }, "ordinateur : largeur de 2400");
  assert.deepEqual(uploadSize(3000, 1000, 3, 1500), { width: 1500, height: 500 }, "mobile");
  assert.deepEqual(uploadSize(900, 300, 10, 2400), { width: 900, height: 300 });
  const panorama = uploadSize(8000, 400, 10, 2400);
  assert.ok(panorama.width <= 4096 && panorama.height >= 200, "un panorama garde assez de hauteur pour le recadrage");
  const tall = uploadSize(3000, 9000, 10, 2400);
  assert.ok(tall.width * tall.height <= 8_000_000 && tall.height <= 4096);
  assert.deepEqual(uploadSize(300, 30, 10, 2400, true), { width: 2400, height: 240 }, "un SVG est dessiné à la bonne taille");
  assert.ok(UPLOAD_BUDGET_BYTES < 4.5 * 1024 * 1024);
});

test("les images animées sont reconnues et partent telles quelles", async () => {
  assert.equal(await isAnimatedImage(new Blob(["GIF89a"], { type: "image/gif" })), true);
  assert.equal(await isAnimatedImage(new Blob(["RIFF....WEBPVP8X....ANIM"], { type: "image/webp" })), true);
  assert.equal(await isAnimatedImage(new Blob(["\x89PNG....acTL"], { type: "image/png" })), true);
  assert.equal(await isAnimatedImage(new Blob(["RIFF....WEBPVP8 "], { type: "image/webp" })), false);
  assert.equal(await isAnimatedImage(new Blob(["jpeg"], { type: "image/jpeg" })), false);
});

test("la console accepte toutes les images, compresse avant l'envoi et n'annonce plus de refus pour le format", () => {
  const admin = read("src/components/AdminBannersClient.tsx");
  assert.equal(admin.match(/accept="image\/\*"/g)?.length, 2);
  assert.match(admin, /prepareBannerImage\(file, 10, 2400\), prepareBannerImage\(mobileFile, 3, 1500\)/);
  assert.match(admin, /<strong>10:1<\/strong>[\s\S]*<strong>3:1<\/strong>/, "les formats par défaut sont affichés");
  assert.match(admin, /Acceptées, recadrées automatiquement/);
  assert.doesNotMatch(admin, /Format non accepté|px au minimum|vérifiez les formats/);
});
