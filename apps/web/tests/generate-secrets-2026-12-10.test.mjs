// Audit A01 : le générateur de secrets local produit des valeurs qui respectent les règles de l'API et refuse d'écrire dans un fichier ou un journal.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";

const script = new URL("../../../scripts/generate-secrets.py", import.meta.url).pathname;
const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

function run(extra = []) {
  const out = execFileSync(python, [script, ...extra, "--allow-redirect"], { encoding: "utf8" });
  const values = Object.fromEntries(out.split("\n").filter((line) => /^[A-Z][A-Z0-9_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  return { out, values };
}

test("les secrets générés respectent les longueurs exigées par l'API", { skip: !python }, () => {
  const { values } = run();
  assert.deepEqual(Object.keys(values).sort(), ["DJANGO_ADMIN_PASSWORD", "DJANGO_ADMIN_PATH", "DJANGO_SECRET_KEY", "ECARNET_MONITOR_WEBHOOK_SECRET", "ECARNET_OPS_PORTAL_ID", "ECARNET_OPS_PORTAL_SECRET"]);
  assert.ok(values.DJANGO_SECRET_KEY.length >= 50 && new Set(values.DJANGO_SECRET_KEY).size >= 5, "contrôle de déploiement Django (W009)");
  assert.ok(values.DJANGO_ADMIN_PASSWORD.length >= 20, "bootstrap_admin exige 20 caractères");
  assert.match(values.DJANGO_ADMIN_PASSWORD, /^[A-Za-z0-9\-_.:+=@]{32}$/);
  assert.ok(/[a-z]/.test(values.DJANGO_ADMIN_PASSWORD) && /[A-Z]/.test(values.DJANGO_ADMIN_PASSWORD) && /\d/.test(values.DJANGO_ADMIN_PASSWORD));
  assert.ok(values.ECARNET_OPS_PORTAL_SECRET.length >= 24, "MIN_SECRET_LENGTH du portail ops");
  assert.ok(values.ECARNET_OPS_PORTAL_ID.length >= 4, "MIN_ID_LENGTH du portail ops");
  assert.match(values.DJANGO_ADMIN_PATH, /^gestion-[a-z0-9]{14}\/$/);
});

test("deux exécutions donnent des valeurs différentes", { skip: !python }, () => {
  const first = run().values;
  const second = run().values;
  for (const name of Object.keys(first)) assert.notEqual(first[name], second[name], name);
});

test("sans terminal, le script refuse d'écrire les secrets (fichier, journal, tee)", { skip: !python }, () => {
  const result = spawnSync(python, [script], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /DJANGO_SECRET_KEY=/);
  assert.match(result.stderr, /Refusé/);
});

test("le script rappelle les secrets que seuls les fournisseurs peuvent émettre", { skip: !python }, () => {
  const { out } = run();
  for (const name of ["DATABASE_URL", "CLOUDINARY_API_SECRET", "EMAIL_HOST_PASSWORD", "GOOGLE_CLIENT_SECRET", "ECARNET_VAPID_PRIVATE_KEY"]) assert.match(out, new RegExp(name));
});
