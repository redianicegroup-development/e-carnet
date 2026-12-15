// Audit A19 : le formulaire de contact n'a plus qu'un chemin, celui de l'API (enregistrement, limite de débit partagée, notification sans donnée personnelle).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const repo = (rel) => new URL(`../../../${rel}`, import.meta.url);
const text = (rel) => readFileSync(repo(rel), "utf8");

test("le second envoi par la route Next et contact.js n'existent plus", () => {
  assert.equal(existsSync(repo("contact.js")), false);
  assert.equal(existsSync(repo("apps/web/src/app/api/contact/route.js")), false);
});

test("le formulaire n'appelle que l'API et n'attend plus d'e-mail de notification côté navigateur", () => {
  const form = text("apps/web/src/components/landing/ContactSection.tsx");
  assert.match(form, /apiPost<\{ id: string \}>\("\/api\/v1\/identity\/contact\/", payload\)/);
  assert.doesNotMatch(form, /\/api\/contact["'`]/);
  assert.doesNotMatch(form, /emailWarning|emailResponse/);
});

test("aucun import ne remonte à la racine du dépôt par une chaîne de ../", () => {
  const files = ["apps/web/src/components/landing/ContactSection.tsx", "apps/web/src/lib/contact.ts"];
  for (const file of files) assert.doesNotMatch(text(file), /\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/\.\.\//, file);
});

test("l'équipe est prévenue par l'API : destinataires déclarés dans render.yaml, sans donnée personnelle dans le message", () => {
  assert.match(text("render.yaml"), /key: ECARNET_CONTACT_NOTIFY_TO\n\s+sync: false/);
  const views = text("apps/api/apps/identity/contact_views.py");
  assert.match(views, /def notify_team\(contact: ContactMessage\)/);
  assert.match(views, /Prévient l'équipe sans transmettre de donnée personnelle/);
});
