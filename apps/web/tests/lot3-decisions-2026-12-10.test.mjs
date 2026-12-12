// Lot 3 : décisions du propriétaire (rattachements dépliés, vaccins saisis par les agents) et conteneur de l'API non-root (audit A18).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const web = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const repo = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

test("« Mes rattachements » (professionnel) est toujours déplié", () => {
  const access = web("src/components/ProfessionalAccess.tsx");
  assert.match(access, /<CollapsibleSection title="Mes rattachements" alwaysOpen /);
  assert.doesNotMatch(access, /title="Mes rattachements" initiallyOpen/);
});

test("les vaccins sont saisis par les agents de vaccination : plus de tuile dans « Ce que je déclare », l'ancienne adresse renvoie à l'historique", () => {
  const carnet = web("src/components/PatientCarnet.tsx");
  assert.doesNotMatch(carnet, /slug: "vaccins"|Mes vaccins|<Vaccinations/);
  assert.doesNotMatch(carnet, /"documents" \| "vaccins"/);
  const page = web("src/app/patient/carnet/vaccins/page.tsx");
  assert.match(page, /redirect\("\/patient\/historique"\)/);
  assert.match(web("src/components/PatientHistory.tsx"), /title="Mes vaccins"/, "le patient les retrouve en lecture dans Visites");
});

test("le conteneur de l'API ne tourne plus en root", () => {
  const dockerfile = repo("apps/api/Dockerfile");
  assert.match(dockerfile, /useradd --system --no-create-home --uid 10001/);
  assert.match(dockerfile, /chown -R ecarnet:ecarnet \/app/);
  assert.ok(dockerfile.indexOf("collectstatic") < dockerfile.indexOf("USER ecarnet"), "collectstatic s'exécute avant de quitter root");
  assert.ok(dockerfile.indexOf("USER ecarnet") < dockerfile.indexOf("CMD ["), "USER précède la commande de démarrage");
});

test("les journaux d'accès de l'API masquent le jeton du QR d'urgence", () => {
  const dockerfile = repo("apps/api/Dockerfile");
  assert.match(dockerfile, /--logger-class config\.log_masking\.MaskingLogger/);
  assert.match(repo("apps/api/config/log_masking.py"), /emergency-card\/qr\//);
});
