// Audit A02 : le titulaire voit si son QR d'urgence est lu par d'autres ; le QR ne redevient jamais valable une fois coupé.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

test("le panneau du QR actif affiche le nombre de lectures et la dernière lecture", () => {
  const panel = read("src/components/PatientEmergencyCardSettingsClient.tsx");
  assert.match(panel, /qr_reads_30d\?: number/);
  assert.match(panel, /qr_last_read_at\?: string \| null/);
  assert.match(panel, /qrReadsLabel\(card\.qr_reads_30d, card\.qr_last_read_at\)/);
  assert.match(panel, /ces 30 derniers jours/);
  assert.match(panel, /Si ce n’est pas vous, désactivez-le/);
});

test("aucune lecture : le message le dit sans inventer de date", () => {
  const panel = read("src/components/PatientEmergencyCardSettingsClient.tsx");
  assert.match(panel, /Aucune lecture de ce QR ces 30 derniers jours/);
});

test("le QR n'est toujours pas proposé à l'activation dans l'interface (décision produit du 13/11/2026)", () => {
  const panel = read("src/components/PatientEmergencyCardSettingsClient.tsx");
  assert.doesNotMatch(panel, /qr_enabled: true/);
});
