"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LinkedProvidersSettingsClient } from "./LinkedProvidersSettingsClient";
import { ProfileSummary } from "./ProfileSummary";
import { SettingsDirectory, type SettingsNavItem } from "./SettingsDirectory";
import { SettingsModal } from "./SettingsModal";
import { PersonalInformationSettings } from "./PersonalInformationSettings";
import { SettingsMoreSection } from "./SettingsMoreSection";
import { OfflineDataToggle } from "./OfflineDataToggle";
import { PatientEmergencyCardSettingsClient } from "./PatientEmergencyCardSettingsClient";
import { LandingFeedbackWidget } from "./LandingFeedbackWidget";
import { ThemeSettingsClient } from "./ThemeSettingsClient";
import { AccountActionRequestsSettingsClient } from "./AccountActionRequestsSettingsClient";
import { primeCsrf, readCsrfToken } from "../infrastructure/api/client";
import { cleanUpBeforeLogout } from "../lib/logout";
import { LogoutAllSetting } from "./LogoutAllSetting";
import { ProfessionalCredentialsSettings } from "./ProfessionalCredentialsSettings";
import { EstablishmentLogo } from "./EstablishmentLogo";
import "./establishment-logo.css";
import "./establishment-settings.css";
import { usePilotOpen } from "./shell/usePilot";

type Profile = { professional_title: string; specialty: string; professional_identifier: string; active_establishment: string | null; stamp_uploaded: boolean; signature_uploaded: boolean };
type Establishment = { id: string; name: string; status: string; logo?: string };
type Account = { email: string; first_name: string; last_name: string; avatar_url?: string; is_privileged: boolean; contexts: { role: string; is_active: boolean }[] };
type Envelope<T> = { data?: T; message?: string; detail?: string };
const API = "";

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { credentials: "include", cache: "no-store" });
  const payload = await response.json() as Envelope<T>;
  if (response.status === 401 || response.status === 403) throw new Error("SESSION_REQUIRED");
  if (!response.ok) throw new Error(payload.message ?? payload.detail ?? "Service indisponible.");
  return payload.data as T;
}
function initials(name: string) { return name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "PR"; }

export function ProfessionalSettingsClient() {
  const pilotOpen = usePilotOpen();
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [establishments, setEstablishments] = useState<Establishment[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionRequired, setSessionRequired] = useState(false);
  const [message, setMessage] = useState("Chargement du profil professionnel…");
  const [signingOut, setSigningOut] = useState(false);
  const [activeSection, setActiveSection] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([get<Account>("/api/v1/identity/me/"), get<Profile>("/api/v1/professionals/me/"), get<Establishment[]>("/api/v1/establishments/"), get<Pick<Profile, "professional_identifier" | "stamp_uploaded" | "signature_uploaded">>("/api/v1/professionals/credentials/")])
      .then(([accountData, profileData, establishmentData, credentialsData]) => {
        if (!active) return;
        setAccount(accountData); setProfile({ ...profileData, ...credentialsData }); setEstablishments(establishmentData);
        setMessage("Profil professionnel chargé depuis votre compte.");
      }).catch((error: unknown) => {
        if (!active) return;
        if (error instanceof Error && error.message === "SESSION_REQUIRED") { setSessionRequired(true); setMessage("Connectez-vous pour consulter vos informations professionnelles."); }
        else setMessage(error instanceof Error ? error.message : "Impossible de charger le profil.");
      }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function logout() {
    setSigningOut(true);
    try {
      await cleanUpBeforeLogout(); // push + copie locale des déclarations, tant que la session existe
      const csrf = await primeCsrf();
      if (!csrf.ok) throw new Error("Impossible d’établir une session sécurisée.");
      const response = await fetch(`${API}/api/v1/identity/logout/`, { method: "POST", credentials: "include", headers: { "X-CSRFToken": readCsrfToken() } });
      if (!response.ok) throw new Error("La déconnexion n’a pas abouti.");
      router.push("/connexion"); router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "La déconnexion n’a pas abouti."); setSigningOut(false); }
  }

  if (sessionRequired) return <section className="card settings-auth-gate"><span className="eyebrow">Espace professionnel sécurisé</span><h2>Connexion requise</h2><p className="muted">Votre profil professionnel et vos rattachements sont visibles après connexion.</p><div className="actions"><Link className="button primary" href="/connexion?next=%2Fprofessionnel%2Fparametres">Se connecter</Link><Link className="button" href="/">Accueil</Link></div></section>;

  const activeEstablishment = establishments.find((item) => item.id === profile?.active_establishment);
  const fullName = `${account?.first_name ?? ""} ${account?.last_name ?? ""}`.trim() || account?.email || "Profil professionnel";
  const allNavItems: SettingsNavItem[] = [
    { id: "personnel", title: "Mes informations personnelles", description: "Nom, prénom, date de naissance et photo.", icon: "idcard" },
    { id: "professionnel", title: "Informations professionnelles", description: "Profession et spécialité déclarée.", icon: "stethoscope" },
    { id: "etablissement", title: activeEstablishment ? `Mon établissement — ${activeEstablishment.name}` : "Mon établissement", description: "Établissement actif et rattachements.", icon: "building" },
    { id: "etablissements-partenaires", title: "Établissements proches de moi", description: "Carte et recherche des hôpitaux, cliniques et centres de santé partenaires.", icon: "pin", href: "/professionnel/parametres/etablissements-proches" },
    { id: "compte", title: "Personnalisation de mon compte", description: "Personnaliser l’apparence de l’application.", icon: "sparkle" },
    { id: "securite", title: "Sécurité et connexion", description: "Fournisseurs de connexion et appareils connectés.", icon: "lock" },
    { id: "hors-connexion", title: "Hors connexion", description: "Naviguer sans réseau avec une copie chiffrée, en lecture seule.", icon: "download" },
    { id: "en-savoir-plus", title: "En savoir plus", description: "Aide, informations et documents Mon E‑Carnet.", icon: "help" },
    { id: "avis", title: "Noter l’application", description: "Partager une suggestion ou signaler un problème.", icon: "pencil" },
  ];
  // Pilotes : la carte des établissements proches n'apparaît qu'à partir du pilote 2.
  const navItems = allNavItems.filter((item) => item.id !== "etablissements-partenaires" || pilotOpen("nearby_establishments"));
  const titleFor = (id: string) => allNavItems.find((item) => item.id === id)?.title ?? "Paramètres";

  return (
    <div className="settings-page professional-settings">
      <ProfileSummary
        avatar={<div className="avatar avatar--large" aria-hidden="true">{account?.avatar_url ? <img src={account.avatar_url} alt="" /> : initials(fullName)}</div>}
        eyebrow="Espace professionnel" name={fullName}
        stats={[{ label: "Profession", value: profile?.professional_title || "Non renseignée" }, { label: "Spécialité", value: profile?.specialty || "À renseigner" }]}
      >
        <p className="notice" role="status" aria-live="polite">{loading ? "Chargement…" : message}</p>
      </ProfileSummary>
      <PatientEmergencyCardSettingsClient variant="professional" />

      <SettingsDirectory items={navItems} activeId={activeSection} onSelect={setActiveSection} onLogout={() => void logout()} logoutDisabled={loading || signingOut} />

      {activeSection === "personnel" && account && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><PersonalInformationSettings account={{ first_name: account.first_name, last_name: account.last_name, email: account.email, avatar_url: account.avatar_url ?? "" }} onSaved={(saved) => setAccount((current) => (current ? { ...current, first_name: saved.first_name, last_name: saved.last_name, avatar_url: saved.avatar_url } : current))} birthRequired /></SettingsModal>}

      {activeSection === "professionnel" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Profil professionnel</span><dl className="settings-details"><div><dt>Profession</dt><dd>{profile?.professional_title || "À renseigner"}</dd></div><div><dt>Spécialité</dt><dd>{profile?.specialty || "À renseigner"}</dd></div></dl><p className="settings-note muted">La spécialité est déclarée par vous. Les justificatifs médicaux ne sont pas collectés par <span className="notranslate" translate="no">Mon E‑Carnet</span> : leur vérification relève de l’établissement.</p><div className="actions"><Link className="button" href="/professionnel/onboarding?retour=parametres">Modifier mon profil</Link></div></div>{profile && <ProfessionalCredentialsSettings profile={profile} onSaved={(saved) => setProfile((current) => current ? { ...current, ...saved } : current)} />}</SettingsModal>}

      {activeSection === "etablissement" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Rattachement</span><dl className="settings-details"><div><dt>Établissement actif</dt><dd>{activeEstablishment ? <span className="professional-dossier__etab"><EstablishmentLogo logo={activeEstablishment.logo} name={activeEstablishment.name} size={32} />{activeEstablishment.name}</span> : (profile?.active_establishment ? "Établissement actif" : "Aucun établissement actif")}</dd></div><div><dt>Email de connexion</dt><dd>{account?.email ?? (loading ? "Chargement…" : "Non disponible")}</dd></div></dl><div className="actions"><Link className="button" href="/professionnel/acces">Gérer les rattachements</Link></div></div></SettingsModal>}

      {activeSection === "compte" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Préférences personnelles</span><p className="muted">Responsable du compte : {fullName} · {account?.email ?? "Email non disponible"}</p><ThemeSettingsClient compact space="professional" /></div></SettingsModal>}

      {activeSection === "securite" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Accès au compte</span><p className="muted">Les autorisations professionnelles sont vérifiées côté API. Les fournisseurs ci-dessous servent uniquement à la connexion au compte.</p><LinkedProvidersSettingsClient nextPath="/professionnel/parametres" /><LogoutAllSetting disabled={loading || signingOut} /><AccountActionRequestsSettingsClient isPrivileged={account?.is_privileged ?? true} /></div></SettingsModal>}


      {activeSection === "hors-connexion" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><OfflineDataToggle audience="third-party" /></SettingsModal>}
      {activeSection === "en-savoir-plus" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><SettingsMoreSection /></SettingsModal>}
      {activeSection === "avis" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Amélioration continue</span><p className="muted">Votre retour aide l’équipe <span className="notranslate" translate="no">Mon E‑Carnet</span> à améliorer l’application. N’indiquez aucune information personnelle ou médicale.</p><LandingFeedbackWidget inline /></div></SettingsModal>}
    </div>
  );
}
