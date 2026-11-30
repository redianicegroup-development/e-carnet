"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiError, apiGet, apiPatch, apiPost } from "../../infrastructure/api/client";
import { cleanUpBeforeLogout } from "../../lib/logout";
import { AdminActivityCharts, type DailyActivityPoint } from "../../components/AdminActivityCharts";
import { AdminUsersClient } from "../../components/AdminUsersClient";
import { AdminOverviewPanel } from "../../components/AdminOverviewPanel";
import { AdminBannersClient } from "../../components/AdminBannersClient";
import { AdminBillingClient } from "../../components/AdminBillingClient";
import { AdminEstablishmentsClient } from "../../components/AdminEstablishmentsClient";
import { AdminSettingsClient } from "../../components/AdminSettingsClient";
import { AdminAuditJournal } from "../../components/AdminAuditJournal";
import { useConfirm } from "../../components/modal/ConfirmProvider";
import { BrandMark } from "../../components/ui/BrandMark";
import { Icon, type IconName } from "../../components/ui/Icon";
import { AppSidebar, type SidebarItem, type SidebarMenuItem } from "../../components/shell/AppSidebar";
import { NotificationBell } from "../../components/notifications/NotificationBell";
import { ScreenLoader } from "../../components/ui/ScreenLoader";
import { AdminPilotClient } from "../../components/AdminPilotClient";

type Visitor = {
  visitor_id: string; first_seen: string; last_seen: string; page_view_count: number;
  auth_page_view_count: number; login_success_count: number; login_failure_count: number;
  registration_count: number; oauth_success_count: number; oauth_link_count: number;
  last_page_category: string; last_auth_event: string; last_auth_event_at: string | null;
  click_count: number; last_click_category: string; last_click_page_category: string; last_click_at: string | null;
  public_page_view_count: number; survey_prompted_at: string | null; survey_completed_at: string | null;
};
type Feedback = {
  id: string; category: string; message: string; rating: number | null; page_category: string;
  status: "new" | "in_progress" | "resolved"; submitted_at: string; updated_at: string;
};
type SurveyResponse = { id: string; rating: number; appreciated: string[]; pain_points: string[]; improvement_suggestion: string; submitted_at: string };
type VisitorSurveyResponse = { id: string; persona: string; found_what: string; barriers: string[]; missing: string; submitted_at: string };
type Dashboard = {
  generated_at: string; visitors_total: number; visitors_active_24h: number;
  page_views_total: number; clicks_total: number; auth_successes_total: number;
  login_failures_total: number; feedback_total: number; feedback_new_total: number; feedback_rated_total: number; feedback_average_rating: number | null;
  survey_prompted_total: number; survey_responses_total: number; survey_completion_rate: number;
  survey_average_rating: number | null; survey_distribution: Record<string, number>;
  visitor_survey_prompted_total: number; visitor_survey_responses_total: number; visitor_survey_completion_rate: number;
  visitor_survey_responses: VisitorSurveyResponse[];
  product_survey_prompted_total: number; product_survey_responses_total: number; product_survey_completion_rate: number;
  product_survey_average_rating: number | null; product_survey_distribution: Record<string, number>;
  product_survey_responses: SurveyResponse[];
  legacy_survey_responses_total: number; legacy_survey_responses: SurveyResponse[];
  daily_activity: DailyActivityPoint[];
  visitors: Visitor[]; feedback: Feedback[]; survey_responses: SurveyResponse[];
};
type AdminProfile = { email: string; first_name: string; last_name: string; avatar_url?: string };
type AdminTab = "overview" | "pilot" | "users" | "establishments" | "billing" | "banners" | "audit" | "feedback" | "settings"
type RetoursView = "feedback" | "activity" | "survey"

/* Neuf onglets, pas treize (« Pilotage » ajouté le 29/11/2026 : niveau de pilote de lancement) : la barre du bas tient sur UNE ligne et ne masque plus le bas des pages. La surveillance technique a son propre portail (/surveillance),
   la récupération de compte n'est plus une fonction de la console, et visites, feedback et enquête vivent dans « Retours ». */
const tabs: { id: AdminTab; label: string; short: string; icon: IconName }[] = [
  { id: "overview", label: "Vue d’ensemble", short: "Accueil", icon: "home" },
  { id: "pilot", label: "Pilotage", short: "Pilotage", icon: "sliders" },
  { id: "users", label: "Utilisateurs", short: "Comptes", icon: "users" },
  { id: "establishments", label: "Établissements", short: "Établ.", icon: "building" },
  { id: "billing", label: "Facturation", short: "Factures", icon: "document" },
  { id: "banners", label: "Bannières", short: "Bannières", icon: "folder" },
  { id: "audit", label: "Journal d’audit", short: "Audit", icon: "clock" },
  { id: "feedback", label: "Retours des visiteurs", short: "Retours", icon: "pencil" },
  { id: "settings", label: "Paramètres", short: "Moi", icon: "user" },
];
/* Anciennes adresses (`/admin#activity`, notifications déjà envoyées…) : elles mènent au nouvel onglet. */
const HASH_TARGETS: Record<string, { tab: AdminTab; view?: RetoursView }> = {
  feedback: { tab: "feedback", view: "feedback" }, activity: { tab: "feedback", view: "activity" }, survey: { tab: "feedback", view: "survey" },
  "account-requests": { tab: "users" }, "representation-transfers": { tab: "users" }, recovery: { tab: "users" }, operations: { tab: "overview" }, pilot: { tab: "pilot" }, pilotage: { tab: "pilot" },
};
const RETOURS: { id: RetoursView; label: string }[] = [{ id: "feedback", label: "Feedback" }, { id: "activity", label: "Visites & clics" }, { id: "survey", label: "Enquête UX" }];
const categoryLabel: Record<string, string> = {
  landing: "Accueil", public: "Pages publiques", auth: "Connexion / inscription",
  patient: "Espace patient", professional: "Espace professionnel", establishment: "Espace établissement", other: "Autre",
};
const clickLabel: Record<string, string> = {
  signup: "Inscription", professional_signup: "Inscription professionnel", login: "Connexion",
  establishment_contact: "Contact établissement", faq: "FAQ", security: "Sécurité", about: "À propos",
  navigation: "Navigation interne", external: "Lien externe", feedback_open: "Ouverture feedback", action: "Action", other: "Autre",
};
const eventLabel: Record<string, string> = {
  auth_page: "Page de connexion consultée", login_success: "Connexion réussie", login_failure: "Échec de connexion",
  registration: "Inscription", oauth_success: "Connexion OAuth réussie", oauth_link: "Fournisseur lié",
};
const feedbackLabel: Record<string, string> = { bug: "Problème", idea: "Suggestion", question: "Question", other: "Autre" };
const feedbackStatusLabel: Record<Feedback["status"], string> = { new: "Nouveau", in_progress: "En cours", resolved: "Traité" };
const appreciatedLabel: Record<string, string> = { organized_carnet: "Carnet organisé", consultation_preparation: "Préparation consultations", access_control: "Contrôle des accès", history_traceability: "Historique", health_content: "Contenu du carnet" };
const painPointLabel: Record<string, string> = { navigation: "Navigation difficile", form_fields: "Champs à revoir", features: "Fonctionnalité difficile", clarity: "Libellés peu clairs", performance: "Lenteur / problème technique", none: "Aucun point bloquant" };
const personaLabel: Record<string, string> = { patient: "Patient ou proche", professional: "Professionnel de santé", establishment: "Établissement", discovery: "Curieux" };
const foundLabel: Record<string, string> = { yes: "Oui", partly: "En partie", no: "Non" };
const barrierLabel: Record<string, string> = { purpose: "Utilité à clarifier", health_privacy: "Inquiétude sur les données", pricing: "Prix à clarifier", steps: "Démarches trop longues", none: "Aucun frein", other: "Autre raison" };
const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });
const formatDate = (value: string | null) => value ? dateFormat.format(new Date(value)) : "—";

function StarRating({ value, label }: { value: number; label: string }) {
  return <span className="admin-stars" role="img" aria-label={label}>{[1, 2, 3, 4, 5].map((star) => <span key={star} className={star <= Math.round(value) ? "is-filled" : ""} aria-hidden="true">★</span>)}</span>;
}

export default function AdminPage() {
  const confirm = useConfirm();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [message, setMessage] = useState("");
  const [refreshMessage, setRefreshMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const [retoursView, setRetoursView] = useState<RetoursView>("feedback");
  const openTab = useCallback((id: string) => {
    const legacy = HASH_TARGETS[id];
    if (legacy) { setActiveTab(legacy.tab); if (legacy.view) setRetoursView(legacy.view); return; }
    const target = tabs.find((tab) => tab.id === id);
    if (target) setActiveTab(target.id);
  }, []);
  // Les notifications de la cloche mènent à `/admin#feedback`, `/admin#account-requests`… : l'onglet correspondant s'ouvre (au chargement et au changement de #).
  useEffect(() => {
    const openFromHash = () => openTab(window.location.hash.replace(/^#/, ""));
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [openTab]);
  const [visitorSearch, setVisitorSearch] = useState("");
  const [feedbackSearch, setFeedbackSearch] = useState("");
  const [surveySearch, setSurveySearch] = useState("");
  const [busyFeedbackId, setBusyFeedbackId] = useState("");
  const [navCollapsed, setNavCollapsed] = useState(true);
  const [adminProfile, setAdminProfile] = useState<AdminProfile | null>(null);
  const profileRequested = useRef(false);

  const loadDashboard = useCallback(async (silent = false, manual = false) => {
    if (!silent) setLoading(true);
    if (manual) setManualRefreshing(true);
    try {
      const data = await apiGet<Dashboard>("/api/v1/identity/admin/dashboard/");
      setDashboard(data);
      if (!profileRequested.current) {
        profileRequested.current = true;
        void apiGet<AdminProfile>("/api/v1/identity/me/").then(setAdminProfile).catch(() => undefined);
      }
      setMessage("");
      setRefreshMessage("");
    } catch (error) {
      if (silent && !(error instanceof ApiError && (error.status === 401 || error.status === 403))) {
        setRefreshMessage("Actualisation momentanément indisponible; les données affichées sont conservées.");
        return;
      }
      setDashboard(null);
      if (error instanceof ApiError && (error.status === 403 || error.status === 401)) setMessage("Connectez-vous avec le compte superadministrateur autorisé pour continuer.");
      else setMessage(error instanceof Error ? error.message : "Impossible de charger le tableau de bord.");
    } finally {
      if (!silent) setLoading(false);
      if (manual) setManualRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadDashboard(), 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadDashboard(true);
    }, 120_000);
    return () => { window.clearTimeout(initialLoad); window.clearInterval(timer); };
  }, [loadDashboard]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSubmitting(true); setMessage("");
    try {
      await apiPost("/api/v1/identity/login/", { email, password });
      setPassword(""); await loadDashboard();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Connexion impossible.");
    } finally { setSubmitting(false); }
  }

  async function signOut() {
    try { await cleanUpBeforeLogout(); await apiPost("/api/v1/identity/logout/"); } catch { /* la session peut déjà être expirée */ }
    setDashboard(null); setAdminProfile(null); profileRequested.current = false; setMessage("Session administrateur fermée.");
  }

  async function askSignOut() {
    const ok = await confirm({ title: "Fermer la session administrateur ?", message: "Vous devrez vous reconnecter pour revoir la console.", confirmLabel: "Me déconnecter", cancelLabel: "Rester connecté", tone: "danger", mood: "farewell" });
    if (ok) await signOut();
  }

  async function updateFeedback(feedbackId: string, status: Feedback["status"]) {
    setBusyFeedbackId(feedbackId);
    try {
      await apiPatch(`/api/v1/identity/admin/feedback/${feedbackId}/`, { status });
      setDashboard((current) => {
        if (!current) return current;
        const previous = current.feedback.find((item) => item.id === feedbackId)?.status;
        const feedback = current.feedback.map((item) => item.id === feedbackId ? { ...item, status } : item);
        const feedbackNewTotal = current.feedback_new_total + (previous === "new" && status !== "new" ? -1 : previous !== "new" && status === "new" ? 1 : 0);
        return { ...current, feedback, feedback_new_total: Math.max(0, feedbackNewTotal) };
      });
    } catch (error) {
      setRefreshMessage(error instanceof Error ? error.message : "Impossible de mettre à jour ce retour.");
    } finally { setBusyFeedbackId(""); }
  }

  if (loading && !dashboard) return <main className="admin-loader"><ScreenLoader label="Vérification de la session administrateur…" /></main>;

  if (!dashboard) return <main className="shell admin-shell"><section className="admin-login card">
    <Link href="/" className="brand admin-login__brand" aria-label="Mon E-Carnet — retourner à la page d’accueil">
      <BrandMark />
      <span className="brand-text"><strong className="notranslate" translate="no">Mon E‑Carnet</strong><small>Retour à l’accueil</small></span>
    </Link>
    <span className="eyebrow"><span className="notranslate" translate="no">Mon E‑Carnet</span> · Administration</span><h1>Console d’administration</h1>
    <p className="muted">Accès réservé aux superadministrateurs autorisés.</p>
    <form className="stack" onSubmit={signIn}>
      <label className="field"><span>Email administrateur</span><input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label className="field"><span>Mot de passe</span><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      {message && <p className="notice" role="alert">{message}</p>}
      <button className="button primary" type="submit" disabled={submitting}>{submitting ? "Connexion…" : "Se connecter"}</button>
    </form>
  </section></main>;

  const filteredVisitors = dashboard.visitors.filter((visitor) => {
    const query = visitorSearch.trim().toLowerCase();
    if (!query) return true;
    return [visitor.visitor_id, visitor.last_page_category, visitor.last_click_category, visitor.last_auth_event]
      .some((value) => value.toLowerCase().includes(query));
  });
  const filteredFeedback = dashboard.feedback.filter((item) => {
    const query = feedbackSearch.trim().toLowerCase();
    return !query || [item.message, item.category, item.page_category, item.status].some((value) => value.toLowerCase().includes(query));
  });
  const filteredSurveyResponses = dashboard.survey_responses.filter((item) => {
    const query = surveySearch.trim().toLowerCase();
    if (!query) return true;
    return [item.improvement_suggestion, ...item.appreciated.map((value) => appreciatedLabel[value] ?? value), ...item.pain_points.map((value) => painPointLabel[value] ?? value), String(item.rating)]
      .some((value) => value.toLowerCase().includes(query));
  });
  const filteredVisitorSurveyResponses = dashboard.visitor_survey_responses.filter((item) => {
    const query = surveySearch.trim().toLowerCase();
    return !query || [personaLabel[item.persona] ?? item.persona, foundLabel[item.found_what] ?? item.found_what, item.missing, ...item.barriers.map((value) => barrierLabel[value] ?? value)].some((value) => value.toLowerCase().includes(query));
  });
  const filteredLegacySurveyResponses = dashboard.legacy_survey_responses.filter((item) => {
    const query = surveySearch.trim().toLowerCase();
    return !query || [item.improvement_suggestion, ...item.appreciated.map((value) => appreciatedLabel[value] ?? value), ...item.pain_points.map((value) => painPointLabel[value] ?? value), String(item.rating)].some((value) => value.toLowerCase().includes(query));
  });

  const adminName = [adminProfile?.first_name, adminProfile?.last_name].filter(Boolean).join(" ") || adminProfile?.email || "Administrateur";
  const adminInitials = `${adminProfile?.first_name?.[0] ?? ""}${adminProfile?.last_name?.[0] ?? ""}`.toUpperCase() || adminProfile?.email?.[0]?.toUpperCase() || "A";

  const tabGroup: Partial<Record<AdminTab, string>> = { overview: "Supervision", pilot: "Supervision", audit: "Supervision", users: "Gestion", establishments: "Gestion", billing: "Gestion", banners: "Gestion", feedback: "Retours", settings: "Compte" };
  const sidebarItems: SidebarItem[] = tabs.map((tab) => ({
    id: tab.id, label: tab.short, long: tab.label, icon: tab.icon, active: activeTab === tab.id,
    onSelect: () => setActiveTab(tab.id), domId: `admin-tab-${tab.id}`, controls: `admin-panel-${tab.id}`, heading: tabGroup[tab.id],
    badge: tab.id === "feedback" ? dashboard.feedback_new_total : undefined,
    ariaLabel: tab.id === "feedback" && dashboard.feedback_new_total > 0 ? `${tab.label}, ${dashboard.feedback_new_total} nouveau(x)` : undefined,
  }));
  const sidebarMenu: SidebarMenuItem[] = [
    { id: "settings", label: "Profil et paramètres", icon: "sliders", onSelect: () => setActiveTab("settings") },
    { id: "logout", label: "Se déconnecter", icon: "logout", tone: "danger", onSelect: () => void askSignOut() },
  ];

  return <div className={`space space--admin${navCollapsed ? " space--nav-collapsed" : ""}`}>
    <AppSidebar
      ariaLabel="Navigation de l’administration"
      brand={{ href: "/admin/", title: "Mon E-Carnet", subtitle: "Console admin" }}
      items={sidebarItems}
      listRole="tablist"
      listLabel="Sections de l’administration"
      account={{ name: adminName, email: adminProfile?.email, initials: adminInitials, avatarUrl: adminProfile?.avatar_url || undefined }}
      menu={sidebarMenu}
      collapsed={navCollapsed}
      onToggle={() => setNavCollapsed((collapsed) => !collapsed)}
      tools={<NotificationBell placement="sidebar" scope="admin" />}
    />
    <main className="space-main admin-space-main">
      <header className="space-mobile-header">
        <Link className="space-mobile-header__brand" href="/admin/" aria-label="Mon E-Carnet, accueil administration">
          <BrandMark />
          <span><strong className="notranslate" translate="no">Mon E‑Carnet</strong><small>Administration</small></span>
        </Link>
        <div className="space-mobile-header__actions"><NotificationBell placement="mobile" scope="admin" /></div>
      </header>
      <header className="admin-page-heading"><div><span className="eyebrow">Console privée</span><h1>Administration <span className="notranslate" translate="no">Mon E‑Carnet</span></h1><p className="muted">Actualisé {formatDate(dashboard.generated_at)} · synchronisation automatique toutes les 2 min</p></div><button type="button" className={`admin-refresh-icon${manualRefreshing ? " is-refreshing" : ""}`} aria-label="Actualiser les données" title="Actualiser les données" aria-busy={manualRefreshing} disabled={manualRefreshing} onClick={() => void loadDashboard(true, true)}><Icon name="refresh" size={20} /></button></header>
      {refreshMessage && <p className="admin-refresh-note" role="status">{refreshMessage}</p>}
      <div className="admin-workspace__content">

    {activeTab === "overview" && <section id="admin-panel-overview" role="tabpanel" aria-labelledby="admin-tab-overview" className="stack-lg">
      <AdminOverviewPanel onOpenTab={openTab} />
      <div className="admin-metrics" aria-label="Indicateurs clés">
        <article className="card admin-metric"><span className="muted">Visiteurs suivis</span><strong>{dashboard.visitors_total}</strong><small>cookies pseudonymes · rétention 90 jours</small></article>
        <article className="card admin-metric"><span className="muted">Actifs sur 24 h</span><strong>{dashboard.visitors_active_24h}</strong><small>visiteurs distincts estimés</small></article>
        <article className="card admin-metric"><span className="muted">Pages vues</span><strong>{dashboard.page_views_total}</strong><small>compteur agrégé global</small></article>
        <article className="card admin-metric"><span className="muted">Clics mesurés</span><strong>{dashboard.clicks_total}</strong><small>catégories, sans URL ni libellé</small></article>
        <article className="card admin-metric"><span className="muted">Connexions / inscriptions</span><strong>{dashboard.auth_successes_total}</strong><small>succès cumulés</small></article>
        <article className="card admin-metric"><span className="muted">Échecs de connexion</span><strong>{dashboard.login_failures_total}</strong><small>compteurs agrégés</small></article>
        <article className="card admin-metric"><span className="muted">Retours reçus</span><strong>{dashboard.feedback_total}</strong><small>{dashboard.feedback_new_total} nouveaux</small></article>
        <article className="card admin-metric"><span className="muted">Facilité moyenne après usage</span>{dashboard.product_survey_average_rating !== null ? <><StarRating value={dashboard.product_survey_average_rating} label={`Facilité moyenne ${dashboard.product_survey_average_rating.toFixed(1)} sur 5`} /><strong>{dashboard.product_survey_average_rating.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}<small className="admin-metric-inline">/5</small></strong></> : <strong>—</strong>}<small>{dashboard.product_survey_responses_total} réponse(s)</small></article>
      </div>
      <AdminActivityCharts data={dashboard.daily_activity} />
      <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Résumé</span><h2>Activité récente</h2></div><div className="admin-inline-actions"><button className="button small" onClick={() => openTab("activity")}>Voir les visites et clics</button><button className="button small" onClick={() => openTab("survey")}>Voir l’enquête UX</button></div></div><p className="muted">Les détails par visiteur pseudonyme, la recherche et les dernières catégories de clic sont disponibles dans l’onglet Visites & clics.</p></section>
    </section>}


    {activeTab === "feedback" && <div className="admin-subtabs" role="group" aria-label="Retours des visiteurs">{RETOURS.map((view) => <button key={view.id} type="button" className="admin-chip" data-active={retoursView === view.id ? "true" : undefined} aria-pressed={retoursView === view.id} onClick={() => setRetoursView(view.id)}><span>{view.label}</span></button>)}</div>}
    {activeTab === "feedback" && retoursView === "activity" && <section id="admin-panel-activity" role="tabpanel" aria-labelledby="admin-tab-activity" className="stack-lg">
      <div className="admin-metrics admin-metrics--compact"><article className="card admin-metric"><span className="muted">Pages vues</span><strong>{dashboard.page_views_total}</strong></article><article className="card admin-metric"><span className="muted">Clics anonymisés</span><strong>{dashboard.clicks_total}</strong></article><article className="card admin-metric"><span className="muted">Connexions réussies</span><strong>{dashboard.auth_successes_total}</strong></article><article className="card admin-metric"><span className="muted">Échecs login</span><strong>{dashboard.login_failures_total}</strong></article></div>
      <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Mesure de fréquentation</span><h2>Visiteurs pseudonymes</h2></div><span className="muted">{filteredVisitors.length} résultat(s) · 200 visiteurs les plus récents chargés</span></div>
        <label className="field admin-search"><span>Rechercher par identifiant ou catégorie</span><input type="search" value={visitorSearch} onChange={(event) => setVisitorSearch(event.target.value)} placeholder="ID, accueil, inscription, clic…" /></label>
        {filteredVisitors.length === 0 ? <p className="empty">Aucun visiteur ne correspond à cette recherche.</p> : <div className="admin-table-wrap"><table className="admin-table admin-table--stack"><thead><tr><th>Visiteur</th><th>Dernière page</th><th>Pages</th><th>Clics</th><th>Dernier clic</th><th>Connexions</th><th>Échecs</th><th>Dernière activité</th></tr></thead><tbody>{filteredVisitors.map((visitor) => <tr key={visitor.visitor_id}><td data-label="Visiteur"><code>{visitor.visitor_id.slice(0, 8)}…</code><small>Depuis {formatDate(visitor.first_seen)}</small></td><td data-label="Dernière page">{categoryLabel[visitor.last_page_category] ?? "Autre"}</td><td data-label="Pages">{visitor.page_view_count}</td><td data-label="Clics">{visitor.click_count}</td><td data-label="Dernier clic">{clickLabel[visitor.last_click_category] ?? "—"}<small>{visitor.last_click_at ? `${categoryLabel[visitor.last_click_page_category] ?? "Autre"} · ${formatDate(visitor.last_click_at)}` : "Aucun clic mesuré"}</small></td><td data-label="Connexions">{visitor.login_success_count + visitor.registration_count + visitor.oauth_success_count}</td><td data-label="Échecs">{visitor.login_failure_count}</td><td data-label="Dernière activité">{formatDate(visitor.last_seen)}<small>{eventLabel[visitor.last_auth_event] ?? "—"}</small></td></tr>)}</tbody></table></div>}
        <p className="admin-privacy-note">Pour protéger la vie privée, le système ne conserve ni texte de bouton, ni URL complète, ni IP, ni user-agent, et ignore les clics dans les espaces de santé et les consoles privées.</p>
      </section>
    </section>}

    {activeTab === "feedback" && retoursView === "feedback" && <section id="admin-panel-feedback" role="tabpanel" aria-labelledby="admin-tab-feedback" className="stack-lg">
      <div className="admin-metrics admin-metrics--compact"><article className="card admin-metric"><span className="muted">Retours reçus</span><strong>{dashboard.feedback_total}</strong></article><article className="card admin-metric"><span className="muted">À traiter</span><strong>{dashboard.feedback_new_total}</strong></article><article className="card admin-metric"><span className="muted">Note moyenne de l’application</span>{dashboard.feedback_average_rating !== null ? <><StarRating value={dashboard.feedback_average_rating} label={`Note moyenne : ${dashboard.feedback_average_rating} sur 5`} /><strong>{dashboard.feedback_average_rating.toLocaleString("fr-FR")} / 5</strong><small>{dashboard.feedback_rated_total} note{dashboard.feedback_rated_total > 1 ? "s" : ""}</small></> : <><strong>—</strong><small>Aucune note pour le moment</small></>}</article></div>
      <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Retours du site</span><h2>Feedback des visiteurs</h2></div><span className="muted">{filteredFeedback.length} résultat(s) · maximum 200 chargés</span></div>
        <label className="field admin-search"><span>Rechercher dans les retours</span><input type="search" value={feedbackSearch} onChange={(event) => setFeedbackSearch(event.target.value)} placeholder="Mot, catégorie, statut…" /></label>
        {filteredFeedback.length === 0 ? <p className="empty">Aucun retour ne correspond à cette recherche.</p> : <div className="admin-feedback-list">{filteredFeedback.map((item) => <article className="admin-feedback-item" key={item.id}><div className="admin-feedback-head"><div><span className="badge">{feedbackLabel[item.category] ?? item.category}</span><span className={`badge admin-feedback-status admin-feedback-status--${item.status}`}>{feedbackStatusLabel[item.status]}</span></div><small>{categoryLabel[item.page_category] ?? "Autre"} · {formatDate(item.submitted_at)}</small></div>{item.rating ? <p className="admin-feedback-rating"><StarRating value={item.rating} label={`Note : ${item.rating} sur 5`} /> <strong>{item.rating}/5</strong></p> : null}{item.message ? <p className="admin-feedback-message">{item.message}</p> : <p className="admin-feedback-message muted">Note seule, sans message.</p>}<label className="field admin-feedback-select"><span>Statut</span><select value={item.status} disabled={busyFeedbackId === item.id} onChange={(event) => void updateFeedback(item.id, event.target.value as Feedback["status"])}><option value="new">Nouveau</option><option value="in_progress">En cours</option><option value="resolved">Traité</option></select></label></article>)}</div>}
        <p className="admin-privacy-note">Les retours sont anonymes; le formulaire ne demande pas d’adresse email. Il demande aux visiteurs de ne pas inclure de données de santé ou d’identifiants.</p>
      </section>
    </section>}

    {activeTab === "feedback" && retoursView === "survey" && <section id="admin-panel-survey" role="tabpanel" aria-labelledby="admin-tab-survey" className="stack-lg">
      <div className="admin-metrics admin-metrics--compact">
        <article className="card admin-metric"><span className="muted">Enquête visiteurs proposée</span><strong>{dashboard.visitor_survey_prompted_total}</strong><small>après cinq pages publiques</small></article>
        <article className="card admin-metric"><span className="muted">Réponses visiteurs</span><strong>{dashboard.visitor_survey_responses_total}</strong><small>{dashboard.visitor_survey_completion_rate.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}% de réponse</small></article>
        <article className="card admin-metric"><span className="muted">Enquête produit proposée</span><strong>{dashboard.product_survey_prompted_total}</strong><small>après une première action réussie</small></article>
        <article className="card admin-metric"><span className="muted">Réponses utilisateurs</span><strong>{dashboard.product_survey_responses_total}</strong><small>{dashboard.product_survey_completion_rate.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}% de réponse</small></article>
        <article className="card admin-metric"><span className="muted">Facilité moyenne</span>{dashboard.product_survey_average_rating !== null ? <><StarRating value={dashboard.product_survey_average_rating} label={`Facilité moyenne ${dashboard.product_survey_average_rating.toFixed(1)} sur 5`} /><strong>{dashboard.product_survey_average_rating.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}/5</strong></> : <strong>—</strong>}<small>après une tâche dans le carnet</small></article>
      </div>
      <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Enquête de découverte</span><h2>Visiteurs du site</h2></div><span className="muted">{filteredVisitorSurveyResponses.length} réponse(s)</span></div>
        <label className="field admin-search"><span>Rechercher dans les réponses</span><input type="search" value={surveySearch} onChange={(event) => setSurveySearch(event.target.value)} placeholder="Profil, frein, suggestion…" /></label>
        {filteredVisitorSurveyResponses.length === 0 ? <p className="empty">Aucune réponse ne correspond à cette recherche.</p> : <div className="admin-feedback-list">{filteredVisitorSurveyResponses.map((item) => <article className="admin-feedback-item" key={item.id}><div className="admin-feedback-head"><div><span className="badge">{personaLabel[item.persona] ?? item.persona}</span><span className="badge">A trouvé : {foundLabel[item.found_what] ?? item.found_what}</span></div><small>{formatDate(item.submitted_at)}</small></div><div><strong>Freins à la création d’un compte</strong><div className="admin-survey-tags">{item.barriers.length ? item.barriers.map((value) => <span className="badge" key={value}>{barrierLabel[value] ?? value}</span>) : <span className="muted">Aucun choix</span>}</div></div>{item.missing && <div><strong>Ce qui manque sur le site</strong><p className="admin-feedback-message">{item.missing}</p></div>}</article>)}</div>}
        <p className="admin-privacy-note">Réponses anonymes, sans email ni identifiant visiteur.</p>
      </section>
      <section className="card admin-survey-summary"><div><span className="eyebrow">Facilité d’usage</span><h2>Après la première action</h2><p className="muted">La note est publiée sur l’accueil uniquement à partir de 30 réponses.</p></div><div className="admin-survey-distribution">{[5, 4, 3, 2, 1].map((score) => { const count = dashboard.product_survey_distribution[String(score)] ?? 0; const percent = dashboard.product_survey_responses_total ? count * 100 / dashboard.product_survey_responses_total : 0; return <div className="admin-survey-distribution-row" key={score}><span>{score} / 5</span><div className="admin-survey-bar" aria-label={`${percent.toFixed(0)} %`}><span style={{ width: `${percent}%` }} /></div><strong>{count}</strong></div>; })}</div><p className="admin-privacy-note">1 = très difficile · 5 = très facile</p></section>
      <section className="card admin-table-card"><div className="admin-table-title"><div><span className="eyebrow">Enquête produit</span><h2>Retour des utilisateurs connectés</h2></div><span className="muted">{filteredSurveyResponses.length} réponse(s) · maximum 200 chargées</span></div>
        {filteredSurveyResponses.length === 0 ? <p className="empty">Aucune réponse ne correspond à cette recherche.</p> : <div className="admin-feedback-list">{filteredSurveyResponses.map((item) => <article className="admin-feedback-item" key={item.id}><div className="admin-feedback-head"><div className="admin-survey-response-rating"><StarRating value={item.rating} label={`Facilité ${item.rating} sur 5`} /><strong>{item.rating}/5</strong></div><small>{formatDate(item.submitted_at)}</small></div><div><strong>Apprécié</strong><div className="admin-survey-tags">{item.appreciated.length ? item.appreciated.map((value) => <span className="badge" key={value}>{appreciatedLabel[value] ?? value}</span>) : <span className="muted">Aucun choix indiqué</span>}</div></div><div><strong>Freins rencontrés</strong><div className="admin-survey-tags">{item.pain_points.length ? item.pain_points.map((value) => <span className="badge" key={value}>{painPointLabel[value] ?? value}</span>) : <span className="muted">Aucun point signalé</span>}</div></div>{item.improvement_suggestion && <div><strong>Amélioration proposée</strong><p className="admin-feedback-message">{item.improvement_suggestion}</p></div>}</article>)}</div>}
        <p className="admin-privacy-note">Réponses sans email ni identifiant de compte. La moyenne publique reste masquée sous 30 réponses.</p>
      </section>
      {dashboard.legacy_survey_responses_total > 0 && <details className="card admin-table-card admin-survey-archive"><summary><strong>Ancienne enquête archivée</strong> <span className="muted">({dashboard.legacy_survey_responses_total} réponse(s))</span></summary><div className="admin-feedback-list">{filteredLegacySurveyResponses.map((item) => <article className="admin-feedback-item" key={item.id}><div className="admin-feedback-head"><StarRating value={item.rating} label={`Note historique ${item.rating} sur 5`} /><small>{formatDate(item.submitted_at)}</small></div>{item.improvement_suggestion && <p className="admin-feedback-message">{item.improvement_suggestion}</p>}</article>)}</div></details>}
    </section>}

    {activeTab === "establishments" && <section id="admin-panel-establishments" role="tabpanel" aria-labelledby="admin-tab-establishments" className="grid admin-management-grid">
      <AdminEstablishmentsClient aside={<article className="card"><span className="eyebrow">Limites du rôle</span><h2>Contrôle administratif, pas clinique</h2><p className="muted">Le staff <span className="notranslate" translate="no">Mon E‑Carnet</span> ne vérifie pas les justificatifs personnels du médecin dans ce parcours. L’établissement vérifie ses médecins, émet un code temporaire et décide des demandes de rattachement. L’espace établissement n’accède jamais aux dossiers médicaux.</p></article>} />
    </section>}
    {activeTab === "pilot" && <section id="admin-panel-pilot" role="tabpanel" aria-labelledby="admin-tab-pilot"><AdminPilotClient /></section>}
    {activeTab === "users" && <section id="admin-panel-users" role="tabpanel" aria-labelledby="admin-tab-users"><AdminUsersClient /></section>}
    {activeTab === "audit" && <section id="admin-panel-audit" role="tabpanel" aria-labelledby="admin-tab-audit"><AdminAuditJournal /></section>}
    {activeTab === "banners" && <section id="admin-panel-banners" role="tabpanel" aria-labelledby="admin-tab-banners"><AdminBannersClient /></section>}
    {activeTab === "billing" && <section id="admin-panel-billing" role="tabpanel" aria-labelledby="admin-tab-billing"><AdminBillingClient /></section>}
    {activeTab === "settings" && <section id="admin-panel-settings" role="tabpanel" aria-labelledby="admin-tab-settings"><AdminSettingsClient onLogout={() => void askSignOut()} /></section>}
      </div>
    </main>
  </div>;
}
