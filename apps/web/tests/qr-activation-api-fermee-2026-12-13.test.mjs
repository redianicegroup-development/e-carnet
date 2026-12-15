// Audit A02, lot 5 (13/12/2026) : l'API n'active plus le QR d'urgence. Elle accepte seulement de le couper, comme le dit l'interface.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");
const api = (rel) => readFileSync(`${root}../api/${rel}`, "utf8");

test("le serializer refuse qr_enabled=true et ne réactive plus rien", () => {
  const source = api("apps/patients/serializers.py");
  const card = source.slice(source.indexOf("class PatientEmergencyCardSerializer"));
  assert.match(card, /def validate_qr_enabled\(self, value\):\s+if value:\s+raise serializers\.ValidationError\(QR_ACTIVATION_CLOSED\)/);
  assert.doesNotMatch(card, /F\("qr_version"\)/, "plus de nouveau jeton émis par l'API");
  assert.doesNotMatch(card, /def update\(/, "plus de logique de réactivation");
  assert.doesNotMatch(source, /from django\.db\.models import F\b/, "import devenu inutile");
});

test("l'interface dit la même chose que l'API : le QR ne se réactive pas, et elle n'envoie jamais true", () => {
  const panel = read("src/components/PatientEmergencyCardSettingsClient.tsx");
  assert.match(panel, /Il n’est plus possible de le réactiver\./);
  assert.doesNotMatch(panel, /qr_enabled: true/);
});

test("un QR déjà actif reste lisible : la lecture publique et son jeton signé ne changent pas", () => {
  const views = api("apps/patients/views.py");
  assert.match(views, /qr_token": f"\{card\.id\}\.\{card\.qr_version\}\.\{qr_signature\(card\.id, card\.qr_version\)\}" if card\.qr_enabled else ""/);
  assert.match(views, /filter\(pk=card_id, qr_enabled=True, qr_version=version\)/);
});
