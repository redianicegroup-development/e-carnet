import type { EmergencyCardView } from "../components/emergency-card/EmergencyCardVisual";
import { EMERGENCY_CARD_MAX_AGE_MS, isExpired } from "./offline-policy";

/**
 * Copie locale de la carte d'urgence ouverte par QR (`/urgence/<token>`), sur l'appareil de celui qui la consulte.
 * Durée : 24 h, puis la copie est SUPPRIMÉE (et pas seulement ignorée). Elle l'est aussi dès que le serveur répond que le QR
 * n'existe plus (404/410), et à chaque ouverture d'une carte pour toutes les copies périmées.
 *
 * Audit A12 : la copie n'est plus en clair et ne contient plus le jeton. L'enregistrement est repéré par une empreinte du jeton
 * (SHA-256, d'un autre libellé que la clé) et la carte est chiffrée en AES-GCM avec une clé dérivée du jeton : sur un poste partagé,
 * lire la base ne donne ni la carte ni de quoi ouvrir le QR. Sans WebCrypto (contexte non sécurisé), rien n'est gardé.
 * Un ancien enregistrement en clair est supprimé à la mise à niveau de la base (version 2).
 */
const DB_NAME = "ecarnet-public-emergency-v1";
const DB_VERSION = 2;
const STORE_NAME = "cards";

type CachedCard = { id: string; iv: string; payload: string; cachedAt: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function cryptoApi(): SubtleCrypto | null {
  const api = (globalThis as { crypto?: Crypto }).crypto;
  return api?.subtle ?? null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function digest(subtle: SubtleCrypto, label: string, token: string): Promise<ArrayBuffer> {
  return subtle.digest("SHA-256", encoder.encode(`ecarnet.emergency-offline.${label}:${token}`));
}

/** Identifiant de l'enregistrement : une empreinte, d'où l'on ne retrouve pas le jeton. */
async function recordId(subtle: SubtleCrypto, token: string): Promise<string> {
  return Array.from(new Uint8Array(await digest(subtle, "id", token)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Clé de chiffrement dérivée du jeton : sans lui, la copie est illisible. */
async function cardKey(subtle: SubtleCrypto, token: string): Promise<CryptoKey> {
  return subtle.importKey("raw", await digest(subtle, "key", token), "AES-GCM", false, ["encrypt", "decrypt"]);
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); } catch { resolve(null); return; }
    request.onupgradeneeded = () => {
      // Version 1 : copies en clair, repérées par le jeton. On les supprime, puis on repart sur le format chiffré.
      if (request.result.objectStoreNames.contains(STORE_NAME)) request.result.deleteObjectStore(STORE_NAME);
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

/** Transaction validée avant de rendre la main : un effacement demandé est un effacement terminé. */
async function inTransaction(mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const transaction = db.transaction(STORE_NAME, mode);
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
      work(transaction.objectStore(STORE_NAME));
    } catch { resolve(false); }
  });
  db.close();
  return ok;
}

export async function cacheEmergencyCard(token: string, data: EmergencyCardView, now: number = Date.now()): Promise<void> {
  const subtle = cryptoApi();
  if (!subtle) return; // pas de chiffrement possible : mieux vaut ne rien garder qu'une copie lisible
  try {
    const id = await recordId(subtle, token);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(id) }, await cardKey(subtle, token), encoder.encode(JSON.stringify(data)));
    const row: CachedCard = { id, iv: toBase64(iv), payload: toBase64(new Uint8Array(cipher)), cachedAt: new Date(now).toISOString() };
    await inTransaction("readwrite", (store) => { store.put(row); });
  } catch { /* chiffrement impossible : aucune copie */ }
}

/** Le QR n'existe plus ou a été renouvelé : la copie ne doit plus jamais être affichée. */
export async function forgetEmergencyCard(token: string): Promise<void> {
  const subtle = cryptoApi();
  if (!subtle) return;
  const id = await recordId(subtle, token);
  await inTransaction("readwrite", (store) => { store.delete(id); });
}

/** Supprime toutes les copies de plus de 24 h (aucune n'est affichable, autant ne pas les garder). */
export async function purgeExpiredEmergencyCards(now: number = Date.now()): Promise<void> {
  await inTransaction("readwrite", (store) => {
    const cursorRequest = store.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      if (isExpired((cursor.value as CachedCard).cachedAt, EMERGENCY_CARD_MAX_AGE_MS, now)) cursor.delete();
      cursor.continue();
    };
  });
}

export async function readCachedEmergencyCard(token: string, now: number = Date.now()): Promise<{ data: EmergencyCardView; cachedAt: string } | null> {
  const subtle = cryptoApi();
  if (!subtle) return null;
  const id = await recordId(subtle, token);
  const db = await openDb();
  if (!db) return null;
  const cached = await new Promise<CachedCard | null>((resolve) => {
    try {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
      request.onsuccess = () => resolve((request.result as CachedCard | undefined) ?? null);
      request.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  db.close();
  if (!cached) return null;
  if (isExpired(cached.cachedAt, EMERGENCY_CARD_MAX_AGE_MS, now)) {
    await forgetEmergencyCard(token);
    return null;
  }
  try {
    const plain = await subtle.decrypt({ name: "AES-GCM", iv: fromBase64(cached.iv), additionalData: encoder.encode(id) }, await cardKey(subtle, token), fromBase64(cached.payload));
    return { data: JSON.parse(decoder.decode(plain)) as EmergencyCardView, cachedAt: cached.cachedAt };
  } catch {
    await forgetEmergencyCard(token); // altérée ou d'une autre clé : on ne la montre pas et on ne la garde pas
    return null;
  }
}

/**
 * Demande au service worker de garder la coquille de la page `/urgence/<token>` et les fichiers `/_next/static/` qu'elle a
 * chargés, pour qu'elle se recharge sans réseau (sans cela, le script de la page n'est pas disponible et la copie ci-dessus
 * ne peut jamais s'afficher). La coquille ne contient aucune donnée de santé : la carte vient de l'API, puis de IndexedDB.
 */
export function keepEmergencyPageForOffline(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  const assets = performance.getEntriesByType("resource")
    .map((entry) => { try { return new URL(entry.name); } catch { return null; } })
    .filter((url): url is URL => url !== null && url.origin === window.location.origin && url.pathname.startsWith("/_next/static/"))
    .map((url) => `${url.pathname}${url.search}`);
  navigator.serviceWorker.ready
    .then((registration) => registration.active?.postMessage({ type: "CACHE_EMERGENCY_PAGE", url: window.location.pathname, assets }))
    .catch(() => undefined);
}
