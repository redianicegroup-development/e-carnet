/* Rapports de violation de la politique de sécurité de contenu (audit A10).

   La politique tourne en « Report-Only » : le navigateur signale ce qu'il bloquerait, sans rien bloquer. Ces rapports sont la
   preuve qu'on peut passer en mode bloquant sans casser le site. Ils arrivent d'un navigateur quelconque : on ne garde que ce qui
   sert à décider, et jamais ce qui identifie quelqu'un (adresse complète avec jeton de carte d'urgence, paramètres d'URL). */

export const MAX_REPORT_BYTES = 8 * 1024;
export const MAX_LOG_LINES_PER_MINUTE = 60;

export type CspSummary = { directive: string; blocked: string; page: string; disposition: "report" | "enforce" };

const KEPT_LITERALS = new Set(["inline", "eval", "self", "data", "blob", "wasm-eval", "trusted-types-policy", "trusted-types-sink"]);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** `https://translate.googleapis.com/x?y=1` -> `translate.googleapis.com` ; `inline`, `eval`, `data`… gardés tels quels. */
export function blockedLabel(uri: string): string {
  const value = uri.trim();
  if (!value) return "inline";
  if (KEPT_LITERALS.has(value)) return value;
  if (value.startsWith("data:")) return "data";
  if (value.startsWith("blob:")) return "blob";
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname.slice(0, 80) : "other";
  } catch {
    return "other";
  }
}

/** `https://site/urgence/<jeton>?a=b#c` -> `/urgence/…` : le premier segment dit de quelle page il s'agit, le reste peut être un jeton. */
export function pageLabel(uri: string): string {
  try {
    const segments = new URL(uri).pathname.split("/").filter(Boolean);
    if (!segments.length) return "/";
    const first = segments[0].replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "?";
    return segments.length > 1 ? `/${first}/…` : `/${first}`;
  } catch {
    return "?";
  }
}

function reportBody(parsed: unknown): Record<string, unknown> | null {
  if (Array.isArray(parsed)) {
    const entry = parsed.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).type === "csp-violation") as Record<string, unknown> | undefined;
    return entry && entry.body && typeof entry.body === "object" ? (entry.body as Record<string, unknown>) : null;
  }
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (record["csp-report"] && typeof record["csp-report"] === "object") return record["csp-report"] as Record<string, unknown>;
    if (record.body && typeof record.body === "object") return record.body as Record<string, unknown>;
  }
  return null;
}

/** Réduit un rapport (ancien format `csp-report` ou Reporting API) à quatre champs sûrs, ou `null` s'il n'en est pas un. */
export function summarizeCspReport(raw: string): CspSummary | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const body = reportBody(parsed);
  if (!body) return null;
  const directive = text(body["effective-directive"] || body.effectiveDirective || body["violated-directive"]).split(" ")[0];
  if (!/^[a-z-]{1,40}$/.test(directive)) return null;
  const blocked = text(body["blocked-uri"] ?? body.blockedURL ?? body.blockedURI);
  const page = text(body["document-uri"] ?? body.documentURL);
  return {
    directive,
    blocked: blockedLabel(blocked),
    page: pageLabel(page),
    disposition: text(body.disposition) === "enforce" ? "enforce" : "report",
  };
}

let windowStart = 0;
let linesInWindow = 0;

/** Plafonne les lignes écrites au journal : un visiteur qui renvoie des rapports en boucle ne doit pas le remplir. */
export function allowLogLine(now: number = Date.now()): boolean {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    linesInWindow = 0;
  }
  linesInWindow += 1;
  return linesInWindow <= MAX_LOG_LINES_PER_MINUTE;
}
