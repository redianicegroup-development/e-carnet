// Audit A12 : la copie hors ligne de la carte d'urgence est chiffrée, ne contient pas le jeton et ne survit pas à une altération.
// Le vrai code de src/lib/emergency-card-offline.ts est exécuté sur un faux IndexedDB et le vrai WebCrypto de Node.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createFakeIndexedDB } from "./helpers/fake-indexeddb.mjs";
import { loadTs } from "./helpers/load-ts.mjs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const policy = await import("../src/lib/offline-policy.ts");
const DB = "ecarnet-public-emergency-v1";
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const TOKEN = "0b1c2d3e-0000-4000-8000-000000000000.2.9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0";
const CARD = { name: "Awa Kouassi", blood_group: "O+", allergies: [{ label: "Pénicilline" }], contact_phone: "0102030405" };

function setGlobal(name, value) { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
function browser() {
  const idb = createFakeIndexedDB();
  setGlobal("indexedDB", idb);
  setGlobal("window", { indexedDB: idb, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 20)), clearTimeout });
  setGlobal("navigator", { onLine: true });
  return idb;
}
const cardLib = () => loadTs("src/lib/emergency-card-offline.ts", { "./offline-policy": policy });

test("la copie relue donne la même carte", async () => {
  browser();
  const lib = cardLib();
  await lib.cacheEmergencyCard(TOKEN, CARD, NOW - HOUR);
  const cached = await lib.readCachedEmergencyCard(TOKEN, NOW);
  assert.deepEqual(cached.data, CARD);
});

test("la base ne contient ni le jeton, ni le nom, ni l'allergie, ni le téléphone", async () => {
  const idb = browser();
  await cardLib().cacheEmergencyCard(TOKEN, CARD, NOW);
  const rows = idb.rows(DB, "cards");
  assert.equal(rows.length, 1);
  const stored = JSON.stringify(rows);
  for (const secret of [TOKEN, TOKEN.split(".")[0], TOKEN.split(".")[2], "Awa", "Kouassi", "Pénicilline", "0102030405", "O+"]) {
    assert.ok(!stored.includes(secret), `« ${secret} » ne doit pas apparaître dans la base`);
  }
  assert.deepEqual(Object.keys(rows[0]).sort(), ["cachedAt", "id", "iv", "payload"]);
  assert.match(rows[0].id, /^[0-9a-f]{64}$/);
});

test("avec un autre jeton la copie n'est pas retrouvée", async () => {
  browser();
  const lib = cardLib();
  await lib.cacheEmergencyCard(TOKEN, CARD, NOW);
  assert.equal(await lib.readCachedEmergencyCard(`${TOKEN}x`, NOW), null);
});

test("une copie altérée est refusée ET supprimée", async () => {
  const idb = browser();
  const lib = cardLib();
  await lib.cacheEmergencyCard(TOKEN, CARD, NOW);
  const [row] = idb.rows(DB, "cards");
  const flipped = Buffer.from(row.payload, "base64");
  flipped[0] ^= 0xff;
  idb.seed(DB, "cards", "id", [{ ...row, payload: flipped.toString("base64") }]);
  assert.equal(await lib.readCachedEmergencyCard(TOKEN, NOW), null);
  assert.equal(idb.rows(DB, "cards").length, 0, "une copie illisible ne reste pas sur l'appareil");
});

test("une copie déplacée sous l'identifiant d'un autre jeton n'est pas lisible (identifiant lié au chiffrement)", async () => {
  const idb = browser();
  const lib = cardLib();
  await lib.cacheEmergencyCard(TOKEN, CARD, NOW);
  const [row] = idb.rows(DB, "cards");
  await lib.cacheEmergencyCard("autre-jeton", { n: 1 }, NOW);
  const other = idb.rows(DB, "cards").find((item) => item.id !== row.id);
  idb.seed(DB, "cards", "id", [{ ...row, id: other.id }]);
  assert.equal(await lib.readCachedEmergencyCard("autre-jeton", NOW), null);
});

test("sans WebCrypto (contexte non sécurisé), aucune copie n'est gardée et rien ne plante", async () => {
  const idb = browser();
  const lib = cardLib();
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  setGlobal("crypto", undefined);
  try {
    await lib.cacheEmergencyCard(TOKEN, CARD, NOW);
    assert.equal(idb.rows(DB, "cards").length, 0);
    assert.equal(await lib.readCachedEmergencyCard(TOKEN, NOW), null);
    await lib.forgetEmergencyCard(TOKEN);
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});

test("la base passe en version 2 et supprime les anciennes copies en clair", () => {
  const source = read("src/lib/emergency-card-offline.ts");
  assert.match(source, /DB_VERSION = 2/);
  assert.match(source, /indexedDB\.open\(DB_NAME, DB_VERSION\)/);
  assert.match(source, /deleteObjectStore\(STORE_NAME\)/);
  assert.match(source, /keyPath: "id"/);
  assert.doesNotMatch(source, /keyPath: "token"/);
});
