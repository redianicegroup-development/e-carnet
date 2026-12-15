// Audit A19, complément du test contact-un-seul-chemin-2026-12-10 (qui vérifie la suppression de contact.js, de la route Next et l'appel unique à l'API).
// Ici : ce que l'ancien second envoi (contact.js + Resend) faisait de mal ne revient pas. Il transmettait nom, contact et message vers une boîte Gmail
// codée en dur, avec une limite de débit gardée en mémoire de chaque instance.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");
const repo = (rel) => `${root}../../${rel}`;

test("la page de récupération de compte utilise le même chemin unique", () => {
  assert.match(read("src/components/auth/RecoveryRequestForm.tsx"), /apiPost\("\/api\/v1\/identity\/contact\/"/);
});

test("plus aucune trace de Resend ni de l'adresse codée en dur dans le code livré", () => {
  for (const rel of ["src/components/landing/ContactSection.tsx", "src/lib/contact.ts", "next.config.ts"]) {
    if (!existsSync(`${root}${rel}`)) continue;
    assert.doesNotMatch(read(rel), /RESEND|redianicegroup|resend\.com/i, rel);
  }
});

test("la limite de débit du formulaire est partagée entre instances en production, avec ou sans Redis", () => {
  const settings = readFileSync(repo("apps/api/config/settings.py"), "utf8");
  assert.match(settings, /"contact":\s*os\.environ\.get\("ECARNET_RATE_CONTACT"/);
  assert.match(settings, /production_cache\(os\.environ\)/, "le cache de production vient de config/cache_settings.py");
  const cache = readFileSync(repo("apps/api/config/cache_settings.py"), "utf8");
  assert.match(cache, /DATABASE_CACHE = \{"default": \{"BACKEND": "django\.core\.cache\.backends\.db\.DatabaseCache"/, "sans Redis, le cache est en base, commun à toutes les instances");
  assert.match(cache, /if not url:\s*\n\s*return DATABASE_CACHE, None/, "sans ECARNET_REDIS_URL, rien ne change");
  assert.doesNotMatch(cache, /LocMemCache/, "jamais de cache propre à chaque instance");
});

test("l'API ne met aucune donnée personnelle dans l'e-mail de notification à l'équipe", () => {
  const view = readFileSync(repo("apps/api/apps/identity/contact_views.py"), "utf8");
  const notify = view.slice(view.indexOf("def notify_team"), view.indexOf("class PublicContactView"));
  assert.doesNotMatch(notify, /first_name|last_name|contact_value|contact\.message/);
});
