// Audit A25, complément de nettoyage-depot-2026-12-10 : ce que le zip du lot 4 ne couvrait pas.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

test("le composant PatientEstablishmentViews, que plus rien n'importait, est supprimé", () => {
  assert.equal(existsSync(`${root}src/components/PatientEstablishmentViews.tsx`), false);
});

test("le web n'envoie plus de SVG vide en guise de signature dessinée", () => {
  assert.doesNotMatch(read("src/components/ProfessionalConsultations.tsx"), /attestation_svg/);
  assert.match(read("src/application/professional-access-grants.ts"), /attestation_svg\?: string/, "champ facultatif dans le type");
});

test("l'API n'exige plus attestation_svg mais le contrôle encore quand il est fourni", () => {
  const serializer = readFileSync(`${root}../api/apps/care/serializers.py`, "utf8");
  assert.match(serializer, /attestation_svg = serializers\.CharField\(max_length=20000, trim_whitespace=True, required=False, allow_blank=True\)/);
  const service = readFileSync(`${root}../api/apps/care/consultation_services.py`, "utf8");
  assert.match(service, /sanitize_svg\(legacy_attestation\) if legacy_attestation else ""/);
});
