import { MAX_REPORT_BYTES, allowLogLine, summarizeCspReport } from "../../../lib/csp-report";

/* Point de collecte des violations de la politique de sécurité de contenu (audit A10).
   Le navigateur y envoie un petit rapport quand la politique (encore en « Report-Only ») aurait bloqué quelque chose.
   On n'en garde qu'une ligne sans donnée personnelle dans le journal de l'hébergeur ; on répond toujours 204 : le navigateur n'attend rien. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_REPORT_BYTES) return new Response(null, { status: 413 });
  const raw = (await request.text().catch(() => "")).slice(0, MAX_REPORT_BYTES);
  const summary = summarizeCspReport(raw);
  if (summary && allowLogLine()) {
    console.warn(`[csp] ${summary.disposition} ${summary.directive} bloque=${summary.blocked} page=${summary.page}`);
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
