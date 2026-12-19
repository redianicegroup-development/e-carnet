"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, apiGet, apiPost } from "../../infrastructure/api/client";
import { isSessionMissing } from "../../lib/session";
import { SPACES, contextToActivate, laboratoryRedirect, spaceSwitchTarget, visibleTabsFor, type SpaceId } from "../../lib/spaces";
import { useConfirm } from "../modal/ConfirmProvider";
import { GreetingModal } from "../modal/GreetingModal";
import { BrandMark } from "../ui/BrandMark";
import { ScreenLoader } from "../ui/ScreenLoader";
import { NotificationBell } from "../notifications/NotificationBell";
import { FooterBarsHider } from "./FooterBarsHider";
import { useNewNotifications } from "../notifications/notification-events";
import { ProductTour } from "../tour/ProductTour";
import { HowToTour } from "../tour/HowToTour";
import { TOUR_RESTART_EVENT } from "../../lib/tour";
import { HOWTO_RESTART_EVENT } from "../../lib/howto";
import { AppSidebar, type SidebarItem, type SidebarMenuItem } from "./AppSidebar";
import { TrustedDelegationBanner } from "../TrustedDelegationBanner";
import { RepresentedProfileBanner } from "../RepresentedProfileBanner";
import { OfflineCacheKeeper } from "../OfflineCacheKeeper";
import { PushAutoEnable } from "../PushAutoEnable";
import { ScrollToTopOnNavigate } from "../ScrollToTopOnNavigate";
import { cleanUpBeforeLogout } from "../../lib/logout";
import { purgeOfflineSnapshot } from "../../lib/offline-snapshot";
import { purgeOfflineCache } from "../../lib/offline-cache";
import { NETWORK_RESTORED_EVENT, OFFLINE_NO_COPY_MESSAGE } from "../../lib/network-status";
import { useNetwork } from "../network/NetworkProvider";
import { RevocationNotices, type RevocationNotice } from "../RevocationNotices";
import { lockedFeatureForPath, type PilotState } from "../../lib/pilot";
import { resetAdDismissal } from "../../lib/ad-banner";
import { SpaceBanner } from "../SpaceBanner";

export type SpaceAccount = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  avatar_url: string;
  date_joined?: string;
  is_admin?: boolean;
  must_change_password?: boolean;
  contexts: { role: string; is_active: boolean; onboarding_completed: boolean; is_laboratory?: boolean }[];
  patient_profile: { completed: boolean; id: string | null };
  /** Motifs de révocation pas encore lus (rattachement ou accès de laboratoire retiré par un établissement). */
  revocation_notices?: RevocationNotice[];
  /** Niveau de pilote et fonctions ouvertes (absent avec une API antérieure : tout reste ouvert). */
  pilot?: PilotState;
};

const AccountContext = createContext<SpaceAccount | null>(null);
export const useSpaceAccount = () => useContext(AccountContext);

type PatientAccessQr = { token: string; expiresAt: number };
type PatientAccessQrContextValue = {
  qr: PatientAccessQr | null;
  setQr: (qr: PatientAccessQr | null) => void;
};
const PatientAccessQrContext = createContext<PatientAccessQrContextValue | null>(null);

export function usePatientAccessQr() {
  const context = useContext(PatientAccessQrContext);
  if (!context) throw new Error("Le QR d’accès patient doit être utilisé dans l’espace Patient.");
  return context;
}

export function displayName(account: Pick<SpaceAccount, "first_name" | "last_name" | "email">) {
  return [account.first_name, account.last_name].filter(Boolean).join(" ") || account.email;
}
export function initials(account: Pick<SpaceAccount, "first_name" | "last_name" | "email">) {
  return `${account.first_name[0] ?? ""}${account.last_name[0] ?? ""}`.toUpperCase() || (account.email[0] ?? "?").toUpperCase();
}

/** Initiales d'une structure (« Redianice Santé » → RS) : affichées quand son logo n'est pas encore téléversé. */
function organisationInitials(name: string) {
  return name.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "ET";
}

export function AvatarBadge({ account, size = 40 }: { account: Pick<SpaceAccount, "first_name" | "last_name" | "email" | "avatar_url">; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  // eslint-disable-next-line @next/next/no-img-element -- avatar externe fourni par le compte
  return account.avatar_url ? <img className="avatar" style={style} src={account.avatar_url} alt="" referrerPolicy="no-referrer" /> : <span className="avatar" style={style} aria-hidden="true">{initials(account)}</span>;
}

type State = { status: "loading"; label: string } | { status: "anonymous" } | { status: "error"; message: string } | { status: "ready"; account: SpaceAccount };
const WAKE_RETRY_MS = 2000;
const WAKE_TIMEOUT_MS = 15000;
const WAKE_BUDGET_MS = 120000;

function isTransientConnectionError(error: unknown): boolean {
  return error instanceof TypeError
    || (error instanceof DOMException && error.name === "AbortError")
    || (error instanceof ApiError && [0, 502, 503, 504].includes(error.status));
}

export function SpaceShell({ space, children }: { space: SpaceId; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const confirm = useConfirm();
  const config = SPACES[space];
  const [state, setState] = useState<State>({ status: "loading", label: "Chargement de votre espace…" });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { refreshKey } = useNetwork();
  const [patientAccessQr, setPatientAccessQr] = useState<PatientAccessQr | null>(null);
  const [navCollapsed, setNavCollapsed] = useState(true);
  // Médecin : les onglets cliniques n'apparaissent qu'avec un rattachement actif. `null` = pas encore su (même présentation que « pas rattaché »).
  const [clinicalReady, setClinicalReady] = useState<boolean | null>(null);
  const [clinicalTick, setClinicalTick] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const synced = useRef(false);
  // Espaces établissement et laboratoire : l'avatar du header et de la sidebar est le logo téléversé de la structure (jamais la photo Google du compte).
  const organisationSpace = space === "establishment" || space === "laboratory";
  const [organisation, setOrganisation] = useState<{ name: string; logo: string } | null>(null);
  const [organisationTick, setOrganisationTick] = useState(0);
  const [logoutMessage, setLogoutMessage] = useState("");
  function toggleNav() { setNavCollapsed((current) => !current); }
  // « Changer d'espace » : un seul compte, deux espaces. Le serveur ne reconnaît qu'un contexte actif à la fois, c'est lui qu'on bascule.
  async function switchSpace() {
    const target = spaceSwitchTarget(space, state.status === "ready" ? state.account.contexts : undefined);
    if (!target || switching) return;
    setSwitching(true);
    setSwitchError("");
    try {
      await apiPost("/api/v1/identity/contexts/select/", { role: target.role });
      setPatientAccessQr(null);
      setClinicalReady(null);
      router.push(target.href);
      router.refresh();
    } catch {
      setSwitchError("Le changement d’espace a échoué. Réessayez.");
    } finally {
      setSwitching(false);
    }
  }
  async function logout() {
    const ok = await confirm({ title: "Se déconnecter ?", message: "Vous allez être déconnecté de cet appareil.", note: "Vos données restent enregistrées dans votre compte.", confirmLabel: "Me déconnecter", cancelLabel: "Rester connecté", tone: "danger", mood: "farewell" });
    if (!ok) return;
    setSigningOut(true);
    setLogoutMessage("");
    try {
      await cleanUpBeforeLogout(); // push + copie locale des déclarations : avant la fin de la session, qui sert à les retirer
      await apiPost("/api/v1/identity/logout/");
      router.replace("/connexion");
      router.refresh();
    } catch (error) {
      setLogoutMessage(error instanceof Error ? error.message : "La déconnexion n’a pas abouti.");
      setSigningOut(false);
    }
  }
  const bare = config.bare.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  // Le QR vit dans le shell (il survit au changement d’onglet) mais ne s’affiche que sur l’onglet « Accès et QR » :
  // le shell ne fait que le retirer à l’expiration, sans re-rendre tout l’espace chaque seconde.
  useEffect(() => {
    if (space !== "patient" || !patientAccessQr) return;
    const timer = window.setTimeout(() => setPatientAccessQr(null), Math.max(0, patientAccessQr.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [space, patientAccessQr]);

  // Le QR est à usage unique : dès qu'un professionnel l'a scanné (accès ouvert), il disparaît partout au lieu de rester affiché jusqu'à son expiration.
  useNewNotifications(({ kinds }) => { if (space === "patient" && kinds.includes("access.opened")) setPatientAccessQr(null); });

  // Médecin : dès que l'établissement accepte, refuse ou retire le rattachement, les onglets sont recalculés sans recharger la page
  // (accepté → tous les onglets cliniques apparaissent ; retiré → on revient à l'accueil et au rattachement).
  useNewNotifications(({ kinds }) => { if (space === "professional" && kinds.some((kind) => kind.startsWith("membership."))) setClinicalTick((tick) => tick + 1); });

  useEffect(() => {
    if (space !== "professional" || state.status !== "ready") return;
    let active = true;
    apiGet<{ clinical_access?: { allowed?: boolean } }>("/api/v1/professionals/me/")
      .then((profile) => { if (active) setClinicalReady(profile.clinical_access?.allowed === true); })
      .catch((error: unknown) => { if (active && error instanceof ApiError && error.status === 404) setClinicalReady(false); });
    return () => { active = false; };
  }, [space, state.status, pathname, clinicalTick]);

  useEffect(() => {
    if (!organisationSpace || state.status !== "ready") return;
    let active = true;
    apiGet<{ name: string; logo?: string | null }[]>("/api/v1/establishments/")
      .then((items) => { if (active && items[0]) setOrganisation({ name: items[0].name, logo: items[0].logo ?? "" }); })
      .catch(() => undefined); // sans réponse : initiales du compte, jamais la photo Google
    return () => { active = false; };
  }, [organisationSpace, state.status, organisationTick]);

  // Établissement : le nombre de demandes de rattachement en attente s'affiche en badge sur l'onglet « Demandes » (au changement d'écran,
  // à l'arrivée d'une notification de rattachement, et après chaque décision prise dans la console).
  const [pendingRequests, setPendingRequests] = useState(0);
  const [requestsTick, setRequestsTick] = useState(0);
  useEffect(() => {
    if (space !== "establishment" || state.status !== "ready") return;
    let active = true;
    apiGet<{ id: string; status: string }[]>("/api/v1/establishments/")
      .then((list) => (list[0]?.status === "active" ? apiGet<{ status: string }[]>(`/api/v1/establishments/${list[0].id}/memberships/`) : []))
      .then((rows) => { if (active) setPendingRequests(rows.filter((row) => row.status === "pending").length); })
      .catch(() => undefined); // sans réponse : on garde le dernier nombre connu
    return () => { active = false; };
  }, [space, state.status, pathname, requestsTick]);
  useNewNotifications(({ kinds }) => { if (space === "establishment" && kinds.some((kind) => kind.startsWith("membership."))) setRequestsTick((tick) => tick + 1); });
  useEffect(() => {
    const refresh = () => setRequestsTick((value) => value + 1);
    window.addEventListener("ecarnet:membership-requests-changed", refresh);
    return () => window.removeEventListener("ecarnet:membership-requests-changed", refresh);
  }, []);

  useEffect(() => {
    const refresh = () => setOrganisationTick((value) => value + 1);
    window.addEventListener("ecarnet:establishment-updated", refresh);
    return () => window.removeEventListener("ecarnet:establishment-updated", refresh);
  }, []);

  useEffect(() => {
    const refresh = () => setClinicalTick((value) => value + 1);
    window.addEventListener("ecarnet:professional-updated", refresh);
    return () => window.removeEventListener("ecarnet:professional-updated", refresh);
  }, []);

  // Changement de profil (titulaire ↔ enfant) : le QR d'accès est effacé et la page affichée se recharge pour montrer le contenu du nouveau profil.
  const [profileTick, setProfileTick] = useState(0);
  useEffect(() => {
    const onProfileChange = () => { setPatientAccessQr(null); setProfileTick((value) => value + 1); };
    window.addEventListener("ecarnet:patient-profile-changed", onProfileChange);
    return () => window.removeEventListener("ecarnet:patient-profile-changed", onProfileChange);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function load() {
      const deadline = Date.now() + WAKE_BUDGET_MS;
      let probeFailures = 0; // échecs réseau (aucune réponse) de la sonde : au deuxième, on lit l'identité directement (copie chiffrée si hors connexion)
      setState({ status: "loading", label: "Veuillez patienter, chargement de votre espace…" });
      while (active && Date.now() < deadline) {
        let checkingIdentity = false;
        try {
          if (navigator.onLine !== false && probeFailures < 2) {
            const probeController = new AbortController();
            const timeout = window.setTimeout(() => probeController.abort(), WAKE_TIMEOUT_MS);
            const abortProbe = () => probeController.abort();
            controller.signal.addEventListener("abort", abortProbe, { once: true });
            let probe: Response;
            try {
              probe = await fetch("/api/v1/health/ready/", {
                credentials: "omit",
                cache: "no-store",
                signal: probeController.signal,
              });
            } finally {
              window.clearTimeout(timeout);
              controller.signal.removeEventListener("abort", abortProbe);
            }
            if (!probe.ok) throw new ApiError("Le service démarre encore.", probe.status);
          }

          checkingIdentity = true;
          const account = await apiGet<SpaceAccount>("/api/v1/identity/me/", 20000);
          if (active) setState({ status: "ready", account });
          return;
        } catch (error) {
          if (!active) return;
          if (checkingIdentity && isSessionMissing(error)) {
            void purgeOfflineSnapshot(); // le serveur a répondu : session absente. Ne pas garder de santé sur un appareil déconnecté.
            void purgeOfflineCache();
            resetAdDismissal(); // session perdue : la publicité fermée reviendra à la prochaine connexion
            setState({ status: "anonymous" });
            return;
          }
          if (error instanceof TypeError) {
            if (!checkingIdentity) probeFailures += 1;
            // Sans réseau et sans copie de l'identité (jamais ouvert en ligne sur cet appareil, ou copie effacée) : inutile d'attendre deux minutes.
            if (navigator.onLine === false || (checkingIdentity && probeFailures >= 2)) {
              setState({ status: "error", message: OFFLINE_NO_COPY_MESSAGE });
              return;
            }
          }
          if (!isTransientConnectionError(error)) {
            setState({ status: "error", message: error instanceof Error ? error.message : "Service indisponible." });
            return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, WAKE_RETRY_MS));
        }
      }
      if (active) setState({ status: "error", message: "Le service met plus de temps que prévu à démarrer. Réessayez dans un instant." });
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [loadAttempt, space]);

  // Retour de la connexion alors que l'espace n'avait pas pu s'ouvrir : on réessaie tout seul, sans demander à la personne de recharger.
  useEffect(() => {
    if (state.status !== "error") return;
    const retry = () => setLoadAttempt((attempt) => attempt + 1);
    window.addEventListener(NETWORK_RESTORED_EVENT, retry);
    return () => window.removeEventListener(NETWORK_RESTORED_EVENT, retry);
  }, [state.status]);

  useEffect(() => {
    if (state.status !== "anonymous" || bare) return;
    const requested = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    router.replace(`/connexion?next=${encodeURIComponent(requested)}`);
  }, [state.status, bare, router]);

  // Mot de passe temporaire : le serveur ferme l'API tant qu'il n'est pas remplacé, l'écran de changement est la seule issue.
  const passwordChangePending = state.status === "ready" && state.account.must_change_password === true;
  useEffect(() => {
    if (passwordChangePending) router.replace("/connexion/nouveau-mot-de-passe");
  }, [passwordChangePending, router]);

  // Onboarding de l'établissement : tant que la fiche n'est pas complétée, l'espace reste fermé (le serveur bloque aussi les codes).
  const profilePending = (space === "establishment" || space === "laboratory") && state.status === "ready" && !passwordChangePending && state.account.contexts.some((context) => context.role === "establishment" && !context.onboarding_completed);
  useEffect(() => {
    if (profilePending && !bare) router.replace("/etablissement/fiche");
  }, [profilePending, bare, router]);

  // PRO-21 : le compte d'un laboratoire n'a pas l'espace établissement (ses onglets Dossiers, Équipe, Demandes ne le concernent pas) ;
  // un compte qui n'est pas un laboratoire n'a pas l'espace laboratoire. Le shell choisit l'espace d'après le contexte du compte.
  const spaceRedirect = state.status === "ready" && !bare && !passwordChangePending && !profilePending ? laboratoryRedirect(space, state.account.contexts) : null;
  useEffect(() => {
    if (spaceRedirect) router.replace(spaceRedirect);
  }, [spaceRedirect, router]);

  // Pilotes : une page dont la fonction est fermée (lien direct, favori, notification) renvoie à l'accueil de l'espace.
  // L'espace laboratoire entier dépend du pilote 3 : on y affiche un message au lieu de rediriger (son accueil est fermé aussi).
  const pilotLock = state.status === "ready" && !bare && !passwordChangePending && !profilePending && !spaceRedirect ? lockedFeatureForPath(pathname, state.account.pilot) : null;
  const pilotRedirect = pilotLock && pilotLock !== "laboratory" ? config.home : null;
  useEffect(() => {
    if (pilotRedirect) router.replace(pilotRedirect);
  }, [pilotRedirect, router]);

  const moi = config.tabs[config.tabs.length - 1];
  const shownAccount = state.status === "ready"
    ? organisationSpace
      ? { name: displayName(state.account), email: state.account.email, initials: organisation ? organisationInitials(organisation.name) : initials(state.account), avatarUrl: organisation?.logo || undefined }
      : { name: displayName(state.account), email: state.account.email, initials: initials(state.account), avatarUrl: state.account.avatar_url || undefined }
    : null;
  const showAdminLink = space === "patient" && state.status === "ready" && state.account.is_admin === true;

  const switchTarget = state.status === "ready" ? spaceSwitchTarget(space, state.account.contexts) : null;

  // Lien direct ou favori vers l'autre espace d'un compte professionnel : on active le bon contexte avant de laisser l'espace appeler l'API.
  const toActivate = state.status === "ready" && !bare ? contextToActivate(space, state.account.contexts) : null;
  useEffect(() => {
    if (!toActivate || synced.current) return;
    synced.current = true;
    apiPost("/api/v1/identity/contexts/select/", { role: toActivate }).then(() => setLoadAttempt((n) => n + 1)).catch(() => { synced.current = false; });
  }, [toActivate]);

  // Le compte est toujours le DERNIER onglet de la barre basse mobile (un menu déroulant : profil, aide, déconnexion…). Un médecin pas encore rattaché
  // n'a que l'accueil et le rattachement comme onglets : le compte s'y ajoute quand même, sinon il n'aurait plus aucun accès à son profil ni à la déconnexion
  // depuis son téléphone. Sur grand écran cet onglet est masqué (le menu du compte est en bas de la sidebar).
  const visibleTabs = visibleTabsFor(space, clinicalReady === true);
  const barTabs = visibleTabs.includes(moi) ? visibleTabs : [...visibleTabs, moi];
  const items: SidebarItem[] = barTabs.map((tab) => ({ id: tab.id, label: tab.label, long: tab.long, icon: tab.icon, href: tab.href, active: tab.match(pathname), account: tab === moi, featured: tab.featured === true, badge: space === "establishment" && tab.id === "demandes" && pendingRequests > 0 ? pendingRequests : undefined }));
  const menu: SidebarMenuItem[] = [
    { id: "settings", label: "Profil et paramètres", icon: "sliders", href: moi.href },
    ...(switchTarget ? [{ id: "switch-space", label: switching ? "Changement d’espace…" : `Changer d’espace : ${switchTarget.label.toLowerCase()}`, icon: "refresh" as const, disabled: switching, onSelect: () => void switchSpace() }] : []),
    { id: "help", label: "Centre d’aide", icon: "help", href: "/aide" },
    { id: "tour", label: "Revoir la visite guidée", icon: "sparkle", onSelect: () => window.dispatchEvent(new Event(TOUR_RESTART_EVENT)) },
    { id: "howto", label: "Comment ça marche ?", icon: "help", onSelect: () => window.dispatchEvent(new Event(HOWTO_RESTART_EVENT)) },
    ...(showAdminLink ? [{ id: "admin", label: "Administration", icon: "shield" as const, href: "https://e-carnetci.vercel.app/admin/", external: true }] : []),
    { id: "logout", label: signingOut ? "Déconnexion…" : "Se déconnecter", icon: "logout", tone: "danger", disabled: signingOut, onSelect: () => void logout() },
  ];

  return (
    <div className={`space space--${space}${bare ? " space--bare" : ""}${navCollapsed && !bare ? " space--nav-collapsed" : ""}`}>
      {/* Audit N10 (WCAG 2.4.1) : saut direct au contenu avant la navigation latérale, pour le clavier et les lecteurs d'écran. */}
      <a className="skip-link" href="#contenu">Aller au contenu</a>
      <ScrollToTopOnNavigate />
      <AppSidebar
        ariaLabel={`Navigation de l’${config.label.toLowerCase()}`}
        brand={{ href: bare || state.status !== "ready" ? "/" : config.home, title: "Mon E-Carnet", subtitle: config.label }}
        items={items}
        account={shownAccount}
        accountHref={moi.href}
        menu={menu}
        notice={logoutMessage || switchError}
        tools={state.status === "ready" ? <NotificationBell placement="sidebar" scope={space} /> : null}
        collapsed={navCollapsed}
        onToggle={toggleNav}
        bare={bare}
      />

      <main className="space-main" id="contenu" tabIndex={-1}>
        {!bare && (
          <header className="space-mobile-header">
            <Link className="space-mobile-header__brand" href={config.home} aria-label={`Mon E-Carnet, accueil ${config.label.toLowerCase()}`}>
              <BrandMark />
              <span><strong className="notranslate" translate="no">Mon E‑Carnet</strong><small>{config.label}</small></span>
            </Link>
            {/* Barre haute mobile : la marque et les notifications. Le menu du compte est le dernier onglet de la barre basse (AppSidebar) ; sur grand écran il est en bas de la sidebar. */}
            <div className="space-mobile-header__actions">
              {state.status === "ready" && <NotificationBell placement="mobile" scope={space} />}
            </div>
          </header>
        )}
        {/* Publicité fixée sous l'en-tête, d'un onglet à l'autre (jamais sur les pages de santé : voir lib/ad-banner.ts). */}
        {state.status === "ready" && !bare && !spaceRedirect && !passwordChangePending && !pilotLock && <SpaceBanner space={space} accountId={state.account.id} />}
        {state.status === "loading" && <ScreenLoader label={state.label} />}
        {state.status === "anonymous" && !bare && <div className="skeleton" role="status" aria-live="polite"><span className="sr-only">Redirection vers la connexion…</span><i /><i /><i /></div>}
        {state.status === "error" && !bare && (
          <section className="card gate" role="alert"><h1>{state.message === OFFLINE_NO_COPY_MESSAGE ? "Vous êtes hors connexion" : "Service momentanément indisponible"}</h1><p className="muted">{state.message}</p><div className="actions"><button type="button" className="button primary" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Réessayer</button></div></section>
        )}
        {passwordChangePending && <ScreenLoader label="Redirection vers le choix de votre mot de passe…" />}
        {spaceRedirect && <ScreenLoader label="Ouverture de votre espace…" />}
        {pilotRedirect && <ScreenLoader label="Cette fonction n’est pas encore ouverte. Retour à l’accueil…" />}
        {pilotLock === "laboratory" && (
          <section className="card gate" role="status"><h1>L’espace laboratoire arrive bientôt</h1><p className="muted">Les dépôts de résultats ne sont pas encore ouverts sur Mon E-Carnet. Votre compte est prêt : vous serez prévenu à l’ouverture.</p></section>
        )}
        {((state.status === "ready" && !passwordChangePending && !spaceRedirect && !pilotLock) || bare) && (
          <AccountContext.Provider value={state.status === "ready" ? state.account : null}>
            <PatientAccessQrContext.Provider value={{ qr: patientAccessQr, setQr: setPatientAccessQr }}>
              {space === "patient" && state.status === "ready" && !bare && <TrustedDelegationBanner />}
              {space === "patient" && state.status === "ready" && !bare && <RepresentedProfileBanner />}
              {state.status === "ready" && !bare && <OfflineCacheKeeper space={space} />}
              {space === "patient" && state.status === "ready" && !bare && <PushAutoEnable />}
              <Fragment key={profileTick}><Fragment key={refreshKey}>{children}</Fragment></Fragment>
            </PatientAccessQrContext.Provider>
          </AccountContext.Provider>
        )}
        {!bare && <><FooterBarsHider /><p className="space-footer" data-scroll-top="true"><Link href="/aide">Aide</Link></p></>}
      </main>
      {state.status === "ready" && !bare && !spaceRedirect && !passwordChangePending && (state.account.revocation_notices?.length ?? 0) > 0 && <RevocationNotices notices={state.account.revocation_notices ?? []} />}
      {state.status === "ready" && !bare && !spaceRedirect && !((state.account.revocation_notices?.length ?? 0) > 0) && <GreetingModal account={state.account} space={space} />}
      {state.status === "ready" && !spaceRedirect && !bare && !passwordChangePending && !profilePending && !pilotLock && <ProductTour space={space} accountId={state.account.id} pilot={state.account.pilot} />}
      {state.status === "ready" && !spaceRedirect && !bare && !passwordChangePending && !profilePending && !pilotLock && <HowToTour space={space} accountId={state.account.id} clinical={space === "professional" ? clinicalReady : true} pilot={state.account.pilot} />}
    </div>
  );
}
