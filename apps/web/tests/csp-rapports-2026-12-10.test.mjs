// Audit A10 : les violations de la politique de sécurité de contenu sont collectées sans donnée personnelle.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { allowLogLine, blockedLabel, pageLabel, summarizeCspReport, MAX_LOG_LINES_PER_MINUTE } from "../src/lib/csp-report.ts";

const root = new URL("../", import.meta.url).pathname;
const read = (rel) => readFileSync(`${root}${rel}`, "utf8");

test("un rapport au format historique est réduit à quatre champs sûrs", () => {
  const report = JSON.stringify({ "csp-report": { "document-uri": "https://carnet.example/urgence/ABCDEF.1.signature?x=1#y", "violated-directive": "script-src-elem", "effective-directive": "script-src-elem", "blocked-uri": "https://cdn.exemple.test/lib.js?token=secret", disposition: "report", referrer: "https://autre.example/prive", "source-file": "https://carnet.example/_next/a.js" } });
  const summary = summarizeCspReport(report);
  assert.deepEqual(summary, { directive: "script-src-elem", blocked: "cdn.exemple.test", page: "/urgence/…", disposition: "report" });
  assert.doesNotMatch(JSON.stringify(summary), /ABCDEF|token|secret|autre\.example/);
});

test("un rapport de l'API Reporting est lu aussi", () => {
  const report = JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://carnet.example/patient/carnet", effectiveDirective: "img-src", blockedURL: "inline", disposition: "enforce" } }]);
  assert.deepEqual(summarizeCspReport(report), { directive: "img-src", blocked: "inline", page: "/patient/…", disposition: "enforce" });
});

test("ce qui n'est pas un rapport est ignoré", () => {
  for (const raw of ["", "pas du json", "42", "null", "[]", JSON.stringify({ autre: 1 }), JSON.stringify({ "csp-report": { "violated-directive": "<script>alert(1)</script>" } })]) {
    assert.equal(summarizeCspReport(raw), null, raw);
  }
});

test("les adresses bloquées sont réduites à leur hôte et les pages à leur premier segment", () => {
  assert.equal(blockedLabel("https://translate.googleapis.com/translate_a/element.js?cb=1"), "translate.googleapis.com");
  assert.equal(blockedLabel(""), "inline");
  assert.equal(blockedLabel("eval"), "eval");
  assert.equal(blockedLabel("data:image/png;base64,AAAA"), "data");
  assert.equal(blockedLabel("javascript:alert(1)"), "other");
  assert.equal(pageLabel("https://carnet.example/"), "/");
  assert.equal(pageLabel("https://carnet.example/connexion?retour=/patient"), "/connexion");
  assert.equal(pageLabel("pas une adresse"), "?");
});

test("le journal est plafonné par minute", () => {
  const start = 10_000_000;
  let accepted = 0;
  for (let index = 0; index < MAX_LOG_LINES_PER_MINUTE + 25; index += 1) if (allowLogLine(start + index)) accepted += 1;
  assert.equal(accepted, MAX_LOG_LINES_PER_MINUTE);
  assert.equal(allowLogLine(start + 61_000), true); // nouvelle minute
});

test("la route répond 204, refuse un corps trop gros et la politique pointe par défaut vers elle", () => {
  const route = read("src/app/api/csp-report/route.ts");
  assert.match(route, /status: 204/);
  assert.match(route, /status: 413/);
  assert.match(route, /MAX_REPORT_BYTES/);
  const config = read("next.config.ts");
  assert.match(config, /ECARNET_CSP_REPORT_URI \|\| "\/api\/csp-report"/);
});
