// Audit A07 (a) : la question de récupération vient d'une liste fermée, identique côté web et côté API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");
const apiQuestions = (source) => [...source.matchAll(/^\s+"(Quel[^"]+)",$/gm)].map((match) => match[1]);

test("les questions proposées par le web sont exactement celles que l'API accepte", () => {
  const web = apiQuestions(read("src/components/RecoverySetup.tsx"));
  const api = apiQuestions(readFileSync(new URL("../../api/apps/identity/recovery.py", import.meta.url), "utf8"));
  assert.equal(web.length, 3);
  assert.deepEqual(web, api);
});

test("le formulaire ne propose plus de question libre", () => {
  const form = read("src/components/RecoverySetup.tsx");
  assert.doesNotMatch(form, /__custom__/);
  assert.doesNotMatch(form, /Ma propre question/);
  assert.doesNotMatch(form, /customQuestion/);
});
