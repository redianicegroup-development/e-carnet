"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../infrastructure/api/client";
import { OPS_API, opsGet, opsPatch } from "../infrastructure/api/ops";
import type { Bucket } from "../lib/dashboard-stats";
import { AreaCountChart } from "./dashboard/charts-lazy";
import { ChartCard, KpiSection, KpiStat } from "./dashboard/SpaceKpis";
import { useOutcome } from "./modal/OutcomeProvider";

type ComponentStatus = { status: string; duration_ms?: number; vendor?: string; backend?: string; configured?: boolean; directory_exists?: boolean; writable?: boolean; error?: string };
type OperationsSummary = {
  generated_at: string;
  status: "ok" | "warning" | "error";
  environment: string;
  version: string;
  components: { database: ComponentStatus; cache: ComponentStatus; media: ComponentStatus };
  incidents: Incident[];
  /** Indicateurs agrégés (sans contenu médical) : absents d'un serveur plus ancien, d'où le « ? » partout. */
  metrics?: OperationsMetrics;
  configuration: { ops_portal_configured: boolean; smtp_configured: boolean; database_configured: boolean; external_monitoring_url_configured: boolean };
  limitations: string[];
};
type OperationsMetrics = {
  uptime_seconds: number;
  pending_migrations: number | null;
  latency_history: { at: string; ms: number }[];
  incidents: { open: number; acknowledged: number; resolved_7d: number };
  accounts_total: number;
  accounts_active_24h: number;
  audit_events_24h: number;
};
type Incident = { id: string; incident_key: string; severity: string; category: string; status: "open" | "acknowledged" | "resolved"; summary: string; first_seen_at: string; last_seen_at: string; resolved_at: string | null; resolution_note: string };

const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });
const formatDate = (value: string) => dateFormat.format(new Date(value));
const statusLabel: Record<string, string> = { ok: "Opérationnel", warning: "À vérifier", error: "En erreur", not_configured: "Non configuré" };
const statusClass = (status: string) => status === "ok" ? "is-ok" : status === "error" ? "is-error" : "is-warning";
const clock = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
/** « 2 j 4 h », « 3 h 12 min », « 12 min » : la durée depuis le démarrage du processus. */
function uptimeLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "< 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
  return `${Math.floor(hours / 24)} j ${hours % 24} h`;
}
const incidentLabel: Record<string, string> = { open: "Ouvert", acknowledged: "Reconnu", resolved: "Résolu" };

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge admin-operations-status ${statusClass(status)}`}><span aria-hidden="true">●</span> {statusLabel[status] ?? status}</span>;
}

export function AdminOperationsClient({ onSessionExpired }: { onSessionExpired?: () => void } = {}) {
  const [data, setData] = useState<OperationsSummary | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [incidentBusy, setIncidentBusy] = useState("");
  const outcome = useOutcome();

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      setData(await opsGet<OperationsSummary>(`${OPS_API}/summary/`));
      setMessage("");
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) onSessionExpired?.();
      setMessage(error instanceof ApiError && (error.status === 401 || error.status === 403) ? "Session du portail expirée. Reconnectez-vous." : error instanceof Error ? error.message : "Impossible de charger l’état technique.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onSessionExpired]);

  async function updateIncident(incident: Incident, action: "acknowledge" | "resolve") {
    setIncidentBusy(incident.id);
    try {
      await opsPatch(`${OPS_API}/incidents/${incident.id}/`, { action, resolution_note: action === "resolve" ? "Traité depuis la console opérations." : undefined });
      await load(true);
      void outcome.success(action === "resolve"
        ? { title: "Incident résolu", message: "L’incident est marqué résolu et sort de la liste des incidents ouverts." }
        : { title: "Incident reconnu", message: "L’incident est reconnu : l’équipe sait qu’il est pris en charge." });
    } catch (error) {
      void outcome.failure(error, { title: action === "resolve" ? "Incident non résolu" : "Incident non reconnu", fallback: "La mise à jour a échoué : l’incident garde son état. Réessayez dans un instant." });
    } finally { setIncidentBusy(""); }
  }

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [load]);

  if (loading && !data) return <section className="card"><p className="status" role="status">Lecture de l’état technique…</p></section>;
  if (!data) return <section className="card"><p className="notice" role="alert">{message || "État technique indisponible."}</p><button className="button" type="button" onClick={() => void load(true)}>Réessayer</button></section>;

  const metrics = data.metrics;
  const latency: Bucket[] = (metrics?.latency_history ?? []).map((point, index) => ({ key: `${index}-${point.at}`, label: clock.format(new Date(point.at)), title: formatDate(point.at), count: Math.round(point.ms) }));
  const entries: Array<[string, string, ComponentStatus]> = [["Base de données", "PostgreSQL ou moteur configuré", data.components.database], ["Cache / rate limiting", data.components.cache.backend ?? "Backend Django", data.components.cache], ["Stockage privé", "Répertoire médias de l’instance", data.components.media]];
  return <section className="stack-lg" aria-label="Surveillance technique">
    <div className="admin-operations-header"><div><span className="eyebrow">Exploitation</span><h2>Surveillance technique</h2><p className="muted">Résumé sans contenu médical · dernière lecture {formatDate(data.generated_at)}</p></div><div className="admin-inline-actions"><StatusBadge status={data.status} /><button className="button small" type="button" disabled={refreshing} onClick={() => void load(true)}>{refreshing ? "Actualisation…" : "Actualiser"}</button></div></div>
    {message && <p className="notice" role="status">{message}</p>}
    <KpiSection label="Indicateurs techniques">
      <KpiStat featured icon="signal" label="API" value={statusLabel[data.status] ?? data.status} wordy hint={`${data.environment} · version ${data.version}`} />
      <KpiStat icon="chart" label="Base de données" value={data.components.database.duration_ms ?? null} unit=" ms" hint={statusLabel[data.components.database.status] ?? data.components.database.status} />
      <KpiStat icon="refresh" label="Cache" value={statusLabel[data.components.cache.status] ?? data.components.cache.status} wordy hint="Lecture et écriture de contrôle" />
      <KpiStat icon="download" label="Stockage privé" value={statusLabel[data.components.media.status] ?? data.components.media.status} wordy hint="La capacité Hodi vient d’un monitoring externe" />
      <KpiStat icon="alert" label="Incidents à traiter" value={metrics ? metrics.incidents.open + metrics.incidents.acknowledged : data.incidents.length} hint={metrics ? `${metrics.incidents.open} ouvert(s) · ${metrics.incidents.acknowledged} reconnu(s) · ${metrics.incidents.resolved_7d} résolu(s) sur 7 jours` : "Ouverts ou reconnus"} />
      <KpiStat icon="clock" label="En ligne depuis" value={metrics ? uptimeLabel(metrics.uptime_seconds) : null} wordy hint="Processus courant, remis à zéro à chaque déploiement" />
      <KpiStat icon="users" label="Comptes actifs · 24 h" value={metrics?.accounts_active_24h ?? null} hint={metrics ? `${metrics.accounts_total} comptes · ${metrics.audit_events_24h} actions journalisées sur 24 h` : "Indisponible pour le moment"} />
      <KpiStat icon="sliders" label="Migrations en attente" value={metrics?.pending_migrations ?? null} hint={metrics?.pending_migrations === 0 ? "La base est à jour" : metrics?.pending_migrations ? "À appliquer avant la prochaine mise en ligne" : "Indisponible pour le moment"} />
      <ChartCard title="Latence de la base" subtitle="Dernières lectures de ce processus, en millisecondes" empty={latency.length < 2 ? "Le graphique apparaît après quelques lectures : l’écran se met à jour toutes les minutes." : null}>
        <AreaCountChart data={latency} noun="ms" />
      </ChartCard>
    </KpiSection>
    <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Dépendances</span><h3>Contrôles de disponibilité</h3></div></div><div className="admin-feedback-list">{entries.map(([label, detail, item]) => <article className="admin-feedback-item" key={label}><div className="admin-feedback-head"><div><strong>{label}</strong><p className="muted">{detail}</p></div><StatusBadge status={item.status} /></div><small>{item.duration_ms !== undefined ? `Contrôle en ${item.duration_ms} ms` : item.error ? `Type d’échec : ${item.error}` : "État contrôlé"}</small></article>)}</div></section>
    <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Incidents</span><h3>Incidents techniques ouverts</h3></div><span className="muted">{data.incidents.length} actif(s)</span></div>{data.incidents.length === 0 ? <p className="empty">Aucun incident ouvert ou reconnu.</p> : <div className="admin-feedback-list">{data.incidents.map((incident) => <article className="admin-feedback-item" key={incident.id}><div className="admin-feedback-head"><div><strong>{incident.summary}</strong><p className="muted">{incident.category} · {incident.severity} · depuis {formatDate(incident.first_seen_at)}</p></div><span className={`badge ${incident.status === "open" ? "refused" : "pending"}`}>{incidentLabel[incident.status]}</span></div><div className="admin-inline-actions"><small>Dernière observation : {formatDate(incident.last_seen_at)}</small>{incident.status === "open" && <button className="button small" type="button" disabled={incidentBusy === incident.id} onClick={() => void updateIncident(incident, "acknowledge")}>Reconnaître</button>}<button className="button small" type="button" disabled={incidentBusy === incident.id} onClick={() => void updateIncident(incident, "resolve")}>Marquer résolu</button></div></article>)}</div>}<p className="admin-privacy-note">Les incidents sont techniques et ne doivent jamais contenir de nom, identifiant ou contenu de carnet.</p></section>
    <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Configuration</span><h3>Portes d’exploitation</h3></div></div><div className="admin-feedback-list"><p className="muted">Portail de surveillance : <strong>{data.configuration.ops_portal_configured ? "activé (identifiant et secret posés sur le serveur)" : "non configuré"}</strong></p><p className="muted">Base PostgreSQL externe : <strong>{data.configuration.database_configured ? "configurée" : "non configurée"}</strong></p><p className="muted">SMTP : <strong>{data.configuration.smtp_configured ? "configuré" : "non configuré"}</strong></p><p className="muted">Sonde externe : <strong>{data.configuration.external_monitoring_url_configured ? "URL configurée" : "à connecter"}</strong></p></div></section>
    <section className="card"><h3>Limites de cet écran</h3><ul>{data.limitations.map((item) => <li key={item}>{item}</li>)}</ul><p className="admin-privacy-note">Cet écran ne remplace pas une sonde externe : si l’API est complètement arrêtée, l’alerte doit venir d’un service indépendant.</p></section>
  </section>;
}
