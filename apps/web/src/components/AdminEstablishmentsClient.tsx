"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, apiGet, apiPost } from "../infrastructure/api/client";
import { useConfirm } from "./modal/ConfirmProvider";
import { useOutcome } from "./modal/OutcomeProvider";
import { ShareCodeButton } from "./ShareCodeButton";
import { Profile, ProfileGrid, type ProfileStatus } from "./ui/Profile";
import { KpiSection, KpiStat } from "./dashboard/SpaceKpis";
import "./admin-establishments.css";

type AccessState = "temporary_password" | "expired" | "activated" | "revoked";
/* Clé temporaire relue par l'équipe : verte tant que le responsable ne l'a pas remplacée, grise une fois utilisée, ambre si elle a expiré.
   `value` vaut null quand aucune copie n'a été conservée (accès ouvert avant cette fonction) : on propose alors d'en générer une nouvelle. */
type KeyStatus = "unused" | "used" | "expired";
type TemporaryKeyInfo = { status: KeyStatus; value: string | null };
type Stage = "awaiting_activation" | "awaiting_profile" | "ready";
type Item = {
  id: string;
  name: string;
  status: "active" | "suspended";
  suspended_at: string | null;
  suspension_reason: string;
  internal_code: string | null;
  created_at: string;
  profile_completed_at: string | null;
  /* Mises à jour faites par l'établissement lui‑même (fiche, nom, logo) : l'équipe les voit sans rien demander. */
  updated_at: string | null;
  name_updated_at: string | null;
  original_name: string;
  logo: string;
  stage: Stage;
  administrator: { name: string; email: string } | null;
  access: { email: string; state: AccessState; expires_at: string | null; temporary_key: TemporaryKeyInfo | null } | null;
};
type Listing = { items: Item[]; total: number; truncated: boolean };
type AuditEntry = { id: string; event_type: string; actor_role: string; actor: string; metadata: Record<string, string | number>; created_at: string };
/* Réponse de création / renouvellement : le mot de passe temporaire y figure en clair ; l'équipe le retrouve ensuite dans la fiche de la structure (clé temporaire). */
type Created = {
  email: string;
  account_created: boolean;
  must_change_password: boolean;
  login_url: string;
  expires_at: string | null;
  temporary_password?: string;
  establishment?: { internal_code: string | null };
};
type Credentials = { structure: string; email: string; password: string; loginUrl: string; expiresAt: string | null };

const BLANK = { name: "", email: "", firstName: "", lastName: "", verified: false };
const SUSPENSION_REASONS = [
  ["security_review", "Vérification de sécurité"],
  ["compliance_review", "Vérification de conformité"],
  ["legal_request", "Demande juridique"],
  ["operational", "Motif opérationnel"],
] as const;

const KEY_LABEL: Record<KeyStatus, string> = { unused: "Non utilisée", used: "Utilisée", expired: "Expirée" };
const KEY_TONE: Record<KeyStatus, "ok" | "off" | "warn"> = { unused: "ok", used: "off", expired: "warn" };
const KEY_MASK = "••••-••••-••••-••••";

/* La clé temporaire dans la fiche de la structure : verte tant qu'elle n'est pas utilisée, grise une fois le mot de passe choisi par le
   responsable (elle ne connecte alors plus), ambre si elle a expiré. Masquée par défaut : on l'affiche d'un geste, pour ne pas l'exposer à l'écran. */
function TemporaryKey({ info, expiresAt }: { info: TemporaryKeyInfo; expiresAt: string | null }) {
  const [shown, setShown] = useState(false);
  const detail = info.status === "unused" && expiresAt ? ` · expire le ${when(expiresAt)}` : info.status === "used" ? " · ne connecte plus" : "";
  return (
    <span className="admin-key" data-tone={KEY_TONE[info.status]}>
      <span className="admin-key__state"><span className="admin-key__dot" aria-hidden="true" />{KEY_LABEL[info.status]}{detail}</span>
      {info.value
        ? <span className="admin-key__line">
            <code className="admin-key__value" aria-label={shown ? `Clé temporaire ${info.value}` : "Clé temporaire masquée"}>{shown ? info.value : KEY_MASK}</code>
            <button type="button" className="button small admin-key__toggle" aria-pressed={shown} onClick={() => setShown((value) => !value)}>{shown ? "Masquer" : "Afficher"}</button>
          </span>
        : <span className="muted">{info.status === "unused" ? "Clé non conservée : générez un nouveau mot de passe." : "Valeur non conservée."}</span>}
    </span>
  );
}

/* Libellé et couleur de badge du suivi : une seule étiquette par structure, de la remise du mot de passe jusqu'à « Prête ». */
const FOLLOW_TONE: Record<string, ProfileStatus["tone"]> = { active: "ok", pending: "warn", expired: "warn", revoked: "off" };

function followUp(item: Item): { label: string; tone: string } {
  if (item.status === "suspended") return { label: "Suspendue", tone: "revoked" };
  if (item.stage === "ready") return { label: "Prête", tone: "active" };
  if (item.stage === "awaiting_profile") return { label: "Fiche à compléter", tone: "pending" };
  switch (item.access?.state) {
    case "temporary_password": return { label: "Mot de passe temporaire remis", tone: "pending" };
    case "expired": return { label: "Mot de passe expiré", tone: "expired" };
    case "revoked": return { label: "Accès révoqué", tone: "revoked" };
    default: return { label: "Sans responsable", tone: "expired" };
  }
}

const errorCode = (reason: unknown) => (reason instanceof ApiError && reason.details && typeof reason.details === "object" ? (reason.details as { code?: string }).code : undefined);

const when = (value: string | null) => (value ? new Date(value).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/* L'équipe Mon E‑Carnet saisit le nom vérifié de la structure et l'e‑mail de son responsable. Le serveur mémorise l'e‑mail, crée le
   compte avec un mot de passe temporaire et le révèle ici : l'équipe le transmet hors application, et le retrouve ensuite dans la fiche de la
   structure (clé verte tant qu'elle n'est pas utilisée, grise après). Le responsable se connecte avec son e‑mail et ce mot de passe, ou avec Google
   (même adresse confirmée), choisit son mot de passe, puis complète lui‑même la fiche de son établissement. */
export function AdminEstablishmentsClient({ aside }: { aside?: ReactNode }) {
  const confirm = useConfirm();
  const outcome = useOutcome();
  const [form, setForm] = useState(BLANK);
  const [listing, setListing] = useState<Listing | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [suspendTarget, setSuspendTarget] = useState("");
  const [suspendReason, setSuspendReason] = useState("security_review");
  const [replacementTarget, setReplacementTarget] = useState("");
  const [replacementEmail, setReplacementEmail] = useState("");
  const [replacementFirstName, setReplacementFirstName] = useState("");
  const [replacementLastName, setReplacementLastName] = useState("");
  const [auditTarget, setAuditTarget] = useState("");
  const [panelId, setPanelId] = useState("");
  const [auditItems, setAuditItems] = useState<Record<string, AuditEntry[]>>({});

  useEffect(() => {
    let active = true;
    apiGet<Listing>("/api/v1/establishments/startup/establishments/")
      .then((data) => { if (active) { setListing(data); setError(""); } })
      .catch((reason) => { if (active) setError(errorText(reason, "Liste indisponible.")); });
    return () => { active = false; };
  }, [tick]);

  const refresh = () => setTick((value) => value + 1);
  const panelItem = listing?.items.find((entry) => entry.id === panelId && (suspendTarget === panelId || replacementTarget === panelId || auditTarget === panelId)) ?? null;
  const panelKey = panelItem?.id ?? "";
  useEffect(() => { if (panelKey) document.getElementById("admin-establishment-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [panelKey]);
  function closePanel() { setPanelId(""); setSuspendTarget(""); setReplacementTarget(""); setAuditTarget(""); }

  function resetFeedback() {
    setMessage("");
    setError("");
    setCredentials(null);
    setCopyStatus("");
  }

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    resetFeedback();
    try {
      await action();
      refresh();
      // « Établissement suspendu. Les accès concernés sont bloqués. » : la 1re phrase fait le titre du modal, la suite son message.
      const [first, ...rest] = success.split(/\.\s+/);
      void outcome.success({ title: first.replace(/\.$/, ""), message: rest.join(". ") || "Le changement est enregistré et inscrit au journal d’audit.", note: rest.length ? "Le changement est inscrit au journal d’audit." : undefined });
    } catch (reason) {
      setError(errorText(reason, "Action impossible."));
      void outcome.failure(reason, { title: "Action non effectuée", fallback: "L’action a échoué : rien n’a été modifié. Réessayez dans un instant." });
    } finally {
      setBusy(false);
    }
  }

  async function create(options: { allowDuplicate?: boolean; useExistingAccount?: boolean } = {}) {
    const body = {
      name: form.name,
      responsible_email: form.email,
      responsible_first_name: form.firstName,
      responsible_last_name: form.lastName,
      verification_confirmed: form.verified,
      allow_duplicate: options.allowDuplicate || undefined,
      use_existing_account: options.useExistingAccount || undefined,
    };
    setBusy(true);
    resetFeedback();
    try {
      const created = await apiPost<Created>("/api/v1/establishments/startup/establishments/", body);
      const code = created.establishment?.internal_code ? ` (code ${created.establishment.internal_code})` : "";
      if (created.temporary_password) {
        setCredentials({ structure: form.name.trim(), email: created.email, password: created.temporary_password, loginUrl: created.login_url, expiresAt: created.expires_at });
        setMessage(`Accès créé${code}. Transmettez ses identifiants au responsable. Vous retrouverez la clé temporaire dans la fiche de la structure (verte tant qu’elle n’est pas utilisée, grise ensuite).`);
      } else {
        setMessage(`Accès créé${code}. Le compte de ${created.email} existait déjà : il est rattaché à la structure et garde son mot de passe. Prévenez le responsable de se connecter avec son mot de passe habituel.`);
      }
      setForm(BLANK);
      refresh();
    } catch (reason) {
      const code = errorCode(reason);
      if (reason instanceof ApiError && reason.status === 409 && code === "duplicate_name" && !options.allowDuplicate) {
        setBusy(false);
        const again = await confirm({ title: "Une structure porte déjà ce nom", message: reason.message, note: "Ne continuez que s’il s’agit bien d’un autre établissement homonyme.", confirmLabel: "Créer quand même", tone: "danger" });
        if (again) await create({ ...options, allowDuplicate: true });
        return;
      }
      if (reason instanceof ApiError && reason.status === 409 && code === "account_exists" && !options.useExistingAccount) {
        setBusy(false);
        const link = await confirm({ title: "Un compte existe déjà avec cet e‑mail", message: reason.message, note: "Son mot de passe ne sera pas modifié : le responsable se connectera avec celui qu’il utilise déjà.", confirmLabel: "Rattacher ce compte", cancelLabel: "Revoir l’e‑mail", tone: "danger" });
        if (link) await create({ ...options, useExistingAccount: true });
        return;
      }
      setError(errorText(reason, "Création impossible."));
      void outcome.failure(reason, { title: "Accès non créé", fallback: "La création a échoué : aucun compte n’a été ouvert. Vérifiez le nom et l’e‑mail du responsable puis réessayez." });
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const name = form.name.trim();
    const email = form.email.trim().toLowerCase();
    const accepted = await confirm({
      title: `Créer l’accès de « ${name} » ?`,
      message: `Le compte de ${email} sera créé avec un mot de passe temporaire, affiché ici pour que vous le transmettiez, puis conservé (chiffré) dans la fiche de la structure en cas d’oubli. Le responsable pourra se connecter avec ce mot de passe ou avec Google (même adresse e‑mail), choisir son mot de passe, puis compléter la fiche de l’établissement.`,
      note: "Le nom saisi ici est celui que vous avez vérifié : l’établissement ne pourra plus le modifier.",
      confirmLabel: "Créer l’accès",
      cancelLabel: "Revoir",
    });
    if (accepted) await create();
  }

  async function reissue(item: Item) {
    const email = item.access?.email;
    if (!email) return;
    const accepted = await confirm({
      title: item.access?.state === "revoked" ? "Rouvrir l’accès ?" : "Nouveau mot de passe temporaire ?",
      message: `Un nouveau mot de passe temporaire sera créé pour ${email}. Le précédent cessera de fonctionner.`,
      confirmLabel: "Générer le mot de passe",
    });
    if (!accepted) return;
    setBusy(true);
    resetFeedback();
    try {
      const created = await apiPost<Created>(`/api/v1/establishments/startup/${item.id}/administrator-invitation/`, {});
      if (created.temporary_password) {
        setCredentials({ structure: item.name, email: created.email, password: created.temporary_password, loginUrl: created.login_url, expiresAt: created.expires_at });
        setMessage(`Nouveau mot de passe temporaire créé pour ${email}. Le précédent est invalidé ; transmettez celui-ci. Il est aussi conservé dans la fiche de la structure.`);
      }
      refresh();
    } catch (reason) {
      setError(errorText(reason, "Renouvellement impossible."));
      void outcome.failure(reason, { title: "Mot de passe non renouvelé", fallback: "Le renouvellement a échoué : l’ancien mot de passe temporaire reste valable. Réessayez dans un instant." });
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, done: string, fieldId: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard indisponible");
      await navigator.clipboard.writeText(text);
      setCopyStatus(done);
    } catch {
      const input = document.getElementById(fieldId) as HTMLInputElement | null;
      input?.focus();
      input?.select();
      setCopyStatus("Copie automatique indisponible : le champ est sélectionné, copiez-le manuellement.");
    }
  }

  /* Copie depuis la fiche d'une structure : renvoie la phrase que la fiche affiche au-dessus des boutons. */
  async function copyKey(text: string, done = "Clé copiée."): Promise<string> {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard indisponible");
      await navigator.clipboard.writeText(text);
      return done;
    } catch {
      return "Copie automatique indisponible : affichez la clé puis copiez-la à la main.";
    }
  }

  function transmissionMessage(value: Credentials) {
    return [
      `Mon E‑Carnet — accès administrateur de « ${value.structure} »`,
      `Connexion : ${value.loginUrl}`,
      `Identifiant (e‑mail) : ${value.email}`,
      `Mot de passe temporaire : ${value.password}`,
      "",
      `À votre première connexion, vous devrez choisir un nouveau mot de passe${value.expiresAt ? ` (mot de passe temporaire valable jusqu’au ${when(value.expiresAt)})` : ""}, puis compléter la fiche de votre établissement.`,
      "Vous pouvez aussi vous connecter avec Google : choisissez le compte Google qui porte cette même adresse e‑mail, puis choisissez votre mot de passe.",
    ].join("\n");
  }

  async function revoke(item: Item) {
    const email = item.access?.email;
    if (!email) return;
    const accepted = await confirm({
      title: "Révoquer cet accès ?",
      message: `Le mot de passe temporaire de ${email} ne pourra plus être utilisé.`,
      note: "Vous pourrez toujours générer un nouveau mot de passe temporaire ensuite.",
      confirmLabel: "Révoquer l’accès",
      tone: "danger",
    });
    if (accepted) await run(() => apiPost(`/api/v1/establishments/startup/${item.id}/administrator-invitation/revoke/`, {}), "Accès révoqué.");
  }

  async function changeEstablishmentStatus(item: Item, action: "suspend" | "reactivate") {
    const suspending = action === "suspend";
    const accepted = await confirm({
      title: suspending ? `Suspendre « ${item.name} » ?` : `Réactiver « ${item.name} » ?`,
      message: suspending
        ? "Les actions administratives et les accès cliniques de cette structure seront bloqués. Les données et l’historique ne seront pas supprimés."
        : "Les accès administratifs et cliniques seront de nouveau possibles selon les autorisations déjà en place.",
      note: suspending ? "Choisissez un motif prédéfini. Le changement sera inscrit au journal d’audit." : "La réactivation sera inscrite au journal d’audit.",
      confirmLabel: suspending ? "Suspendre l’établissement" : "Réactiver l’établissement",
      tone: suspending ? "danger" : undefined,
    });
    if (!accepted) return;
    await run(
      () => apiPost(`/api/v1/establishments/startup/${item.id}/status/`, suspending ? { action, reason: suspendReason } : { action }),
      suspending ? "Établissement suspendu. Les accès concernés sont bloqués." : "Établissement réactivé.",
    );
    setSuspendTarget("");
  }

  async function submitReplacement(item: Item) {
    const email = replacementEmail.trim().toLowerCase();
    if (!email || email === item.administrator?.email.toLowerCase() || !replacementFirstName.trim() || !replacementLastName.trim()) {
      setError("Saisissez l’adresse e-mail, le prénom et le nom du nouveau responsable.");
      return;
    }
    const accepted = await confirm({
      title: "Remplacer le responsable ?",
      message: `Le compte de ${item.administrator?.email ?? "l’ancien responsable"} perdra immédiatement son rôle dans « ${item.name} ». Le compte personnel et les autres rôles ne seront pas supprimés.`,
      note: "Le nouveau responsable doit être vérifié hors application. Le remplacement sera inscrit au journal d’audit.",
      confirmLabel: "Confirmer le remplacement",
      tone: "danger",
    });
    if (!accepted) return;
    setBusy(true); resetFeedback();
    try {
      const url = `/api/v1/establishments/startup/${item.id}/administrator-invitation/`;
      let created: Created;
      try {
        created = await apiPost<Created>(url, { email, first_name: replacementFirstName.trim(), last_name: replacementLastName.trim(), confirm_replace: true });
      } catch (reason) {
        if (!(reason instanceof ApiError && reason.status === 409 && errorCode(reason) === "account_exists")) throw reason;
        const link = await confirm({
          title: "Un compte existe déjà avec cet e-mail",
          message: reason.message,
          note: "Le mot de passe du compte existant ne sera pas modifié.",
          confirmLabel: "Rattacher ce compte",
          cancelLabel: "Annuler le remplacement",
          tone: "danger",
        });
        if (!link) return;
        created = await apiPost<Created>(url, { email, first_name: replacementFirstName.trim(), last_name: replacementLastName.trim(), confirm_replace: true, use_existing_account: true });
      }
      if (created.temporary_password) {
        setCredentials({ structure: item.name, email: created.email, password: created.temporary_password, loginUrl: created.login_url, expiresAt: created.expires_at });
        setMessage("Responsable remplacé. Transmettez le mot de passe temporaire affiché une seule fois.");
      } else {
        setMessage(`Responsable remplacé par ${created.email}. Son mot de passe existant n’a pas été modifié.`);
      }
      setReplacementTarget(""); setReplacementEmail(""); refresh();
    } catch (reason) {
      setError(errorText(reason, "Remplacement impossible."));
      void outcome.failure(reason, { title: "Responsable non remplacé", fallback: "Le remplacement a échoué : le responsable actuel est inchangé. Réessayez dans un instant." });
    } finally { setBusy(false); }
  }

  async function toggleAudit(item: Item) {
    if (auditTarget === item.id) { setAuditTarget(""); return; }
    setAuditTarget(item.id);
    if (auditItems[item.id]) return;
    try {
      const result = await apiGet<{ items: AuditEntry[] }>(`/api/v1/establishments/startup/${item.id}/audit/`);
      setAuditItems((current) => ({ ...current, [item.id]: result.items }));
    } catch (reason) {
      setAuditTarget("");
      setError(errorText(reason, "Journal indisponible."));
    }
  }

  const canSubmit = form.name.trim() !== "" && form.email.trim() !== "" && form.verified && !busy;

  const shown = listing?.items ?? [];
  const partial = Boolean(listing?.truncated);
  const sub = (text: string) => (partial ? `${text} · sur les ${shown.length} premiers` : text);
  return (
    <>
      <div className="admin-kpis">
        <KpiSection label="Indicateurs des établissements">
          <KpiStat featured icon="building" label="Établissements" value={listing ? listing.total : null} hint="Créés par l’équipe" />
          <KpiStat icon="check" label="Actifs" value={listing ? shown.filter((item) => item.status === "active").length : null} hint={sub("Espace professionnel ouvert")} />
          <KpiStat icon="clock" label="En attente d’activation" value={listing ? shown.filter((item) => item.stage === "awaiting_activation").length : null} hint={sub("Le responsable n’a pas encore ouvert son accès")} />
          <KpiStat icon="pencil" label="Fiche à compléter" value={listing ? shown.filter((item) => item.stage === "awaiting_profile").length : null} hint={sub("Accès activé, fiche incomplète")} />
          <KpiStat icon="lock" label="Suspendus" value={listing ? shown.filter((item) => item.status === "suspended").length : null} hint={sub("Espace professionnel fermé")} />
        </KpiSection>
      </div>
      <article className="card">
        <span className="eyebrow">Création après validation</span>
        <h2>Créer un établissement et ouvrir l’accès de son responsable</h2>
        <p className="muted">L’établissement transmet ses justificatifs par le canal officiel. Après vérification hors application, saisissez seulement son nom et l’e‑mail de son responsable : le compte est créé avec un mot de passe temporaire, et l’établissement complète le reste lui‑même.</p>
        <form className="grid" onSubmit={submit}>
          <label className="field"><span>Nom de l’établissement (vérifié)</span><input required maxLength={180} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="off" /></label>
          <label className="field"><span>E‑mail du responsable (son identifiant de connexion)</span><input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} autoComplete="off" /></label>
          <div className="field-row">
            <label className="field"><span>Prénom du responsable (facultatif)</span><input maxLength={120} value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} autoComplete="off" /></label>
            <label className="field"><span>Nom du responsable (facultatif)</span><input maxLength={120} value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} autoComplete="off" /></label>
          </div>
          <label className="check-row"><input type="checkbox" checked={form.verified} onChange={(event) => setForm({ ...form, verified: event.target.checked })} /><span>J’ai vérifié les pièces de la structure et l’identité de son responsable, hors application.</span></label>
          <p className="muted">Sans prénom ni nom, le responsable les renseigne en choisissant son mot de passe. Aucun e‑mail n’est envoyé : le mot de passe temporaire s’affiche ci-dessous, une seule fois, pour que vous le lui transmettiez par un canal sûr.</p>
          <button className="button primary" type="submit" disabled={!canSubmit}>Créer l’accès</button>
        </form>
        <p className="notice" role="status" aria-live="polite" hidden={!message}>{message}</p>
        <p className="notice error" role="alert" hidden={!error}>{error}</p>
        {credentials && (
          <div className="notice" role="group" aria-label="Identifiants à transmettre">
            <p><strong>Identifiants de « {credentials.structure} » — à transmettre au responsable.</strong> Le mot de passe temporaire ne sera plus affichable après fermeture de ce bloc{credentials.expiresAt ? `, et expire le ${when(credentials.expiresAt)}` : ""}. Le responsable devra le remplacer dès sa première connexion.</p>
            <label className="field"><span>Adresse de connexion</span><input id="admin-establishment-login-url" type="url" value={credentials.loginUrl} readOnly autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} /></label>
            <label className="field"><span>Identifiant (e‑mail)</span><input id="admin-establishment-login-email" type="text" value={credentials.email} readOnly autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} /></label>
            <label className="field"><span>Mot de passe temporaire</span><input id="admin-establishment-temporary-password" type="text" value={credentials.password} readOnly autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} style={{ fontFamily: "var(--font-mono, monospace)", letterSpacing: ".04em" }} /></label>
            <div className="admin-inline-actions">
              <button type="button" className="button small primary" onClick={() => void copy(transmissionMessage(credentials), "Message copié. Transmettez-le uniquement au responsable concerné.", "admin-establishment-temporary-password")}>Copier le message à transmettre</button>
              <button type="button" className="button small" onClick={() => void copy(credentials.password, "Mot de passe copié.", "admin-establishment-temporary-password")}>Copier le mot de passe</button>
              <ShareCodeButton title="les identifiants du responsable" buildText={() => transmissionMessage(credentials)} />
              <button type="button" className="button small" onClick={() => { setCredentials(null); setCopyStatus(""); }}>J’ai transmis, masquer</button>
            </div>
            <p className="muted" role="status" aria-live="polite">{copyStatus}</p>
          </div>
        )}
      </article>

      {aside}

      <article className="card admin-table-card">
        <div className="admin-table-title">
          <div><span className="eyebrow">Suivi</span><h2>Établissements créés{listing ? ` (${listing.total})` : ""}</h2></div>
          <button type="button" className="button small" onClick={refresh} disabled={busy}>Actualiser</button>
        </div>
        {!listing && !error && <p className="muted">Chargement…</p>}
        {listing && listing.items.length === 0 && <p className="muted">Aucun établissement créé pour l’instant.</p>}
        {listing && listing.items.length > 0 && (
          <>
          <ProfileGrid label="Établissements créés">
            {listing.items.map((item) => {
              const status = followUp(item);
              const state = item.access?.state;
              const pendingActivation = item.stage === "awaiting_activation";
              const renamed = Boolean(item.name_updated_at && item.original_name);
              const openPanel = (kind: "suspend" | "replace") => ({ close }: { close: () => void }) => {
                close();
                setSuspendTarget(kind === "suspend" ? item.id : ""); setReplacementTarget(kind === "replace" ? item.id : ""); setAuditTarget("");
                if (kind === "replace") { setReplacementEmail(""); setReplacementFirstName(""); setReplacementLastName(""); }
                setPanelId(item.id);
              };
              return <Profile
                key={item.id} name={item.name} label={item.name} subtitle={item.internal_code ?? "sans code"} photo={item.logo || null}
                status={{ label: status.label, tone: FOLLOW_TONE[status.tone] ?? "warn" }}
                rows={[
                  { label: "Code", value: item.internal_code ?? "sans code" },
                  { label: "Responsable", value: item.administrator ? <>{item.administrator.name || "—"}<br /><span className="muted admin-break">{item.administrator.email}</span></> : <span className="muted admin-break">{item.access?.email ?? "—"}</span> },
                  { label: "Suivi", value: status.label },
                  { label: "Clé temporaire", value: item.access?.temporary_key ? <TemporaryKey info={item.access.temporary_key} expiresAt={item.access.expires_at} /> : state === "revoked" ? "Accès révoqué" : "—" },
                  { label: "Dernière mise à jour", value: item.profile_completed_at ? when(item.updated_at) : "Fiche non remplie" },
                ]}
                note={renamed ? `Renommé par l’établissement le ${when(item.name_updated_at)} · nom vérifié : ${item.original_name}` : undefined}
                actions={[
                  ...(pendingActivation && item.access && item.status === "active" ? [{ label: state === "revoked" ? "Rouvrir l’accès" : "Nouveau mot de passe", disabled: busy, onClick: ({ close }: { close: () => void }) => { close(); void reissue(item); } }] : []),
                  ...(item.access?.temporary_key?.value ? [{ label: "Copier la clé", onClick: () => copyKey(item.access?.temporary_key?.value ?? "") }] : []),
                  ...(item.access?.temporary_key?.value && item.access.temporary_key.status === "unused" ? [{ label: "Copier le message à transmettre", onClick: () => copyKey(transmissionMessage({ structure: item.name, email: item.access?.email ?? "", password: item.access?.temporary_key?.value ?? "", loginUrl: `${window.location.origin}/connexion`, expiresAt: item.access?.expires_at ?? null }), "Message copié. Transmettez-le uniquement au responsable concerné.") }] : []),
                  ...(pendingActivation && item.access && item.status === "active" && (state === "temporary_password" || state === "expired") ? [{ label: "Révoquer", tone: "danger" as const, disabled: busy, onClick: ({ close }: { close: () => void }) => { close(); void revoke(item); } }] : []),
                  ...(item.administrator && item.status === "active" ? [{ label: "Remplacer le responsable", disabled: busy, onClick: openPanel("replace") }] : []),
                  item.status === "active"
                    ? { label: "Suspendre", tone: "danger" as const, disabled: busy, onClick: openPanel("suspend") }
                    : { label: "Réactiver", tone: "primary" as const, disabled: busy, onClick: ({ close }: { close: () => void }) => { close(); void changeEstablishmentStatus(item, "reactivate"); } },
                  { label: "Journal", onClick: ({ close }: { close: () => void }) => { close(); setSuspendTarget(""); setReplacementTarget(""); setPanelId(item.id); if (auditTarget !== item.id) void toggleAudit(item); } },
                ]}
              />;
            })}
          </ProfileGrid>
          {panelItem && (
            <section className="card stack admin-establishment-panel" id="admin-establishment-panel" aria-label={`Actions pour ${panelItem.name}`}>
              <div className="admin-table-title"><div><span className="eyebrow">Action en cours</span><h3>{panelItem.name}</h3></div><button type="button" className="button small" onClick={closePanel}>Fermer</button></div>
              {panelItem.status === "active" && suspendTarget === panelItem.id && <div className="stack"><label className="field"><span>Motif de suspension</span><select value={suspendReason} onChange={(event) => setSuspendReason(event.target.value)}>{SUSPENSION_REASONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><span className="admin-inline-actions"><button type="button" className="button small danger" disabled={busy} onClick={() => void changeEstablishmentStatus(panelItem, "suspend")}>Confirmer la suspension</button><button type="button" className="button small" onClick={() => setSuspendTarget("")}>Annuler</button></span></div>}
              {panelItem.status === "active" && replacementTarget === panelItem.id && <div className="stack"><label className="field"><span>E-mail du nouveau responsable</span><input type="email" autoComplete="email" value={replacementEmail} onChange={(event) => setReplacementEmail(event.target.value)} /></label><label className="field"><span>Prénom</span><input autoComplete="given-name" value={replacementFirstName} onChange={(event) => setReplacementFirstName(event.target.value)} /></label><label className="field"><span>Nom</span><input autoComplete="family-name" value={replacementLastName} onChange={(event) => setReplacementLastName(event.target.value)} /></label><span className="admin-inline-actions"><button type="button" className="button small danger" disabled={busy || !replacementEmail.trim() || !replacementFirstName.trim() || !replacementLastName.trim()} onClick={() => void submitReplacement(panelItem)}>Confirmer le remplacement</button><button type="button" className="button small" onClick={() => setReplacementTarget("")}>Annuler</button></span></div>}
              {auditTarget === panelItem.id && <section className="stack" aria-label={`Journal de ${panelItem.name}`}><h3>Journal récent — {panelItem.name}</h3>{auditItems[panelItem.id] ? auditItems[panelItem.id].length === 0 ? <p className="empty">Aucun événement enregistré.</p> : auditItems[panelItem.id].map((event) => <article className="record" key={event.id}><div><strong>{event.event_type}</strong><p className="muted">{event.actor} · {event.actor_role}{event.metadata.status ? ` · ${event.metadata.status}` : ""}{event.metadata.reason_code ? ` · motif : ${event.metadata.reason_code}` : ""}{event.metadata.resource_count ? ` · ${event.metadata.resource_count} patients distincts` : ""}</p></div><time dateTime={event.created_at}>{when(event.created_at)}</time></article>) : <p className="muted" role="status">Chargement du journal…</p>}<p className="muted">Les éléments affichés sont limités aux 100 derniers événements et ne contiennent pas de contenu médical.</p></section>}
            </section>
          )}
          </>
        )}
        {listing?.truncated && <p className="muted">Seuls les {listing.items.length} établissements les plus récents sont affichés.</p>}
      </article>
    </>
  );
}
