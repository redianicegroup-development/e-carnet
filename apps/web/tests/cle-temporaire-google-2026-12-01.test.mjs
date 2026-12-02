import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("grille admin : la clé temporaire est verte tant qu'elle n'est pas utilisée, grise ensuite, ambre si expirée", () => {
  const client = read("src/components/AdminEstablishmentsClient.tsx");
  assert.match(client, /unused: "ok", used: "off", expired: "warn"/);
  assert.match(client, /unused: "Non utilisée", used: "Utilisée", expired: "Expirée"/);
  assert.match(client, /<TemporaryKey info=\{item\.access\.temporary_key\}/);
  const css = read("src/components/admin-establishments.css");
  assert.match(css, /\.admin-key\[data-tone="off"\] \{ --key-tone: #8a948f; \}/);
  assert.match(css, /--key-tone: #2f8f68/);
});

test("grille admin : la clé est masquée par défaut, copiable, et le message à transmettre propose aussi Google", () => {
  const client = read("src/components/AdminEstablishmentsClient.tsx");
  assert.match(client, /aria-pressed=\{shown\}/);
  assert.match(client, /label: "Copier la clé"/);
  assert.match(client, /Vous pouvez aussi vous connecter avec Google/);
  assert.match(client, /Clé non conservée : générez un nouveau mot de passe\./, "un compte ouvert avant cette fonction n'a pas de copie : on le dit");
});

test("responsable connecté avec Google : même écran de choix du mot de passe, avec reconnexion Google si la session est ancienne", () => {
  const screen = read("src/components/auth/PasswordChangeRequired.tsx");
  assert.match(screen, /Vous vous êtes connecté\(e\) avec Google/);
  assert.match(screen, /\/api\/v1\/identity\/oauth\/google\/start\/\?intent=login/);
  assert.match(screen, /\{needsCurrent && <PasswordField/, "le champ du mot de passe temporaire reste réservé au cas où le serveur l'exige");
  assert.match(screen, /label="Confirmer le nouveau mot de passe"/);
});
