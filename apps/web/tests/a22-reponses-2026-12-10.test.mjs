// Audit A22 : un seul code « pas connecté » sur la sonde de session, et plus d'appel à une fonction fermée au niveau de pilote.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const web = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const api = (rel) => readFileSync(new URL(`../../api/${rel}`, import.meta.url), "utf8");

test("le tableau de bord professionnel ne sollicite pas la fonction laboratoire quand elle est fermée", () => {
  const kpis = web("src/components/ProfessionalKpis.tsx");
  assert.match(kpis, /usePilotFeature\("laboratory"\)/);
  assert.match(kpis, /labOpen \? listMyPending\(\) : Promise\.reject/);
  assert.match(kpis, /load\(labOpen\)/);
  assert.match(kpis, /\}, \[labOpen\]\);/);
});

test("la sonde de session répond 401 hors connexion (comme le thème), sans changer le reste de l'API", () => {
  assert.match(api("apps/identity/authentication.py"), /def authenticate_header\(self, request\):\n\s+return "Session"/);
  assert.match(api("apps/identity/auth_views.py"), /class CurrentAccountView\(APIView\):\n\s+authentication_classes = \[SessionAuthentication401\]/);
  assert.match(api("config/settings.py"), /"DEFAULT_AUTHENTICATION_CLASSES": \["rest_framework\.authentication\.SessionAuthentication"\]/);
});

test("le web continue d'accepter 401 et 403 comme « pas de session »", () => {
  assert.match(web("src/lib/session.ts"), /status === 401 \|\| status === 403/);
});
