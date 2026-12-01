"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PersonalInformationSettings } from "./PersonalInformationSettings";
import { InfoTip } from "./ui/InfoTip";
import { LinkedProvidersSettingsClient } from "./LinkedProvidersSettingsClient";
import { PatientHealthSettingsClient } from "./PatientHealthSettingsClient";
import { ProfileSummary, usePatientStats } from "./ProfileSummary";
import { SettingsDirectory, type SettingsNavItem } from "./SettingsDirectory";
import { SettingsModal } from "./SettingsModal";
import { SettingsMoreSection } from "./SettingsMoreSection";
import { LandingFeedbackWidget } from "./LandingFeedbackWidget";
import { ThemeSettingsClient } from "./ThemeSettingsClient";
import { AccountActionRequestsSettingsClient } from "./AccountActionRequestsSettingsClient";
import { PatientEmergencyCardSettingsClient } from "./PatientEmergencyCardSettingsClient";
import { PatientProfileSwitcher } from "./PatientProfileSwitcher";
import { ChildPhotoForm } from "./ChildPhotoForm";
import { PatientRepresentationsSettingsClient } from "./PatientRepresentationsSettingsClient";
import { usePatientProfiles } from "./usePatientProfiles";
import { TrustedContactDelegationClient } from "./TrustedContactDelegationClient";
import { PatientNotifications } from "./PatientNotifications";
import { PatientAccessSummarySettings } from "./PatientAccessSummarySettings";
import { PushNotificationToggle } from "./PushNotificationToggle";
import { OfflineDataToggle } from "./OfflineDataToggle";
import { primeCsrf, readCsrfToken } from "../infrastructure/api/client";
import { cleanUpBeforeLogout } from "../lib/logout";
import { accountLabel, profileInitials, profileName, type PatientProfileEntry } from "../lib/patient-profiles";
import { LogoutAllSetting } from "./LogoutAllSetting";
import { usePilotOpen } from "./shell/usePilot";
import type { PilotFeature } from "../lib/pilot";

const API = "";
type Account = { first_name: string; last_name: string; email: string; avatar_url: string; is_privileged: boolean };
const ALL_SECTIONS: SettingsNavItem[] = [
  { id: "personnel", title: "Mes informations personnelles", description: "Nom, photo, date de naissance, téléphone, adresse et couverture santé.", icon: "idcard" },
  { id: "etablissements-partenaires", title: "Établissements proches de moi", description: "Carte et recherche des hôpitaux, cliniques et centres de santé partenaires.", icon: "pin", href: "/patient/parametres/etablissements-proches" },
  { id: "notifications", title: "Notifications", description: "Consulter les notifications de votre carnet et les marquer comme lues.", icon: "bell" },
  { id: "recapitulatif-acces", title: "Récapitulatif des accès", description: "Recevoir un résumé périodique des lectures de votre carnet.", icon: "eye" },
  { id: "hors-connexion", title: "Hors connexion", description: "Naviguer sans réseau avec une copie chiffrée de vos données, en lecture seule.", icon: "download" },
  { id: "proches", title: "Carnet enfant", description: "Créer et gérer le carnet de vos enfants : photo, accès, suppression.", icon: "users" },
  { id: "proches-de-confiance", title: "Proches de confiance", description: "Inviter ou retirer un accès limité à la fiche d’urgence.", icon: "users" },
  { id: "compte", title: "Personnalisation de mon compte", description: "Personnaliser l’apparence de l’application.", icon: "sparkle" },
  { id: "securite", title: "Sécurité et connexion", description: "Fournisseurs de connexion et appareils connectés.", icon: "lock" },
  { id: "en-savoir-plus", title: "En savoir plus", description: "Aide, informations et documents Mon E‑Carnet.", icon: "help" },
  { id: "avis", title: "Noter l’application", description: "Partager une suggestion ou signaler un problème.", icon: "pencil" },
];
/* Pilotes : rubriques d'une fonction que le niveau de pilote n'ouvre pas encore (elles disparaissent de la liste). */
const SECTION_FEATURES: Partial<Record<string, PilotFeature>> = {
  "etablissements-partenaires": "nearby_establishments",
  "recapitulatif-acces": "access_summary",
  proches: "children",
  "proches-de-confiance": "trusted_contacts",
};

function titleFor(id: string) { return ALL_SECTIONS.find((section) => section.id === id)?.title ?? "Paramètres"; }
function initials(account: Account) { return `${account.first_name?.[0] ?? ""}${account.last_name?.[0] ?? ""}`.toUpperCase() || "EC"; }

function PatientSummary({ account, message, profiles, active, onError }: { account: Account; message: string; profiles: PatientProfileEntry[]; active: PatientProfileEntry | null; onError: (message: string) => void }) {
  const stats = usePatientStats(active?.patient_id ?? "holder");
  const holderName = [account.first_name, account.last_name].filter(Boolean).join(" ") || "Mon compte";
  return (
    <ProfileSummary
      avatar={<div className="avatar avatar--large" aria-hidden="true">{active ? (active.avatar_url ? <img src={active.avatar_url} alt="" /> : profileInitials(active)) : account.avatar_url ? <img src={account.avatar_url} alt="" /> : initials(account)}</div>}
      eyebrow={accountLabel(active)}
      eyebrowAction={profiles.length > 0 ? <PatientProfileSwitcher holderName={holderName} holderInitials={initials(account)} holderPhoto={account.avatar_url} profiles={profiles} active={active} onError={onError} /> : undefined}
      name={active ? profileName(active) : holderName} stats={stats}
    >
      <p className="notice" role="status" aria-live="polite">{active ? `Vous consultez le profil de ${active.first_name}. Chacun de vos accès à ce dossier est journalisé.` : message}</p>
    </ProfileSummary>
  );
}

export function AccountSettingsClient() {
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [message, setMessage] = useState("Chargement de votre profil…");
  const [signingOut, setSigningOut] = useState(false);
  const [requestedSection, setActiveSection] = useState<string | null>(null);
  const { usable: childProfiles, active: activeChild } = usePatientProfiles();
  // Les paramètres ne changent PAS quand un compte enfant est ouvert (décision du 19/11/2026) : toutes les rubriques restent là, dont « Carnet enfant »
  // et « Proches de confiance », qui concernent le titulaire. Seule « Mes informations personnelles » suit le profil ouvert (photo de l'enfant).
  const pilotOpen = usePilotOpen();
  // Pilotes : les rubriques d'une fonction fermée disparaissent de la liste (c'est le niveau de pilote qui filtre, pas le profil ouvert).
  const sections = useMemo(() => ALL_SECTIONS.filter((section) => { const feature = SECTION_FEATURES[section.id]; return !feature || pilotOpen(feature); }), [pilotOpen]);
  const activeSection = sections.some((section) => section.id === requestedSection) ? requestedSection : null;

  useEffect(() => {
    // L'ancienne rubrique « sante » est fusionnée dans « Mes informations personnelles ».
    const asked = new URLSearchParams(window.location.search).get("section");
    const requested = asked === "sante" ? "personnel" : asked;
    // Le lien d’accueil ouvre directement la rubrique demandée dans les paramètres.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronise la navigation initiale avec le paramètre URL.
    if (sections.some((section) => section.id === requested)) setActiveSection(requested);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lu une seule fois à l'ouverture ; la liste ne change qu'avec un autre niveau de pilote (rechargement)
  }, []);

  useEffect(() => {
    let active = true;
    fetch(`${API}/api/v1/identity/me/`, { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message ?? "Session requise.");
        if (active) {
          setAccount(payload.data as Account);
          setMessage("Profil chargé depuis votre compte.");
        }
      })
      .catch((error: unknown) => { if (active) setMessage(error instanceof Error ? error.message : "Profil indisponible."); });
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
      router.push("/connexion");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "La déconnexion n’a pas abouti.");
      setSigningOut(false);
    }
  }

  if (!account) return <section className="card"><p className="notice" role="status">{message}</p></section>;
  return (
    <div className="settings-page">
      <PatientSummary account={account} message={message} profiles={childProfiles} active={activeChild} onError={setMessage} />

      <PatientEmergencyCardSettingsClient key={activeChild?.patient_id ?? "holder"} profile={activeChild} />

      <SettingsDirectory items={sections} activeId={activeSection} onSelect={setActiveSection} onLogout={() => void logout()} logoutDisabled={signingOut} />

      {activeSection === "personnel" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}>
        {activeChild
          ? <div className="settings-modal-section">
            <div className="settings-form__heading"><span className="eyebrow">{profileName(activeChild)}</span><InfoTip label="Plus d’informations : profil de l’enfant">Vous modifiez les informations du profil de {activeChild.first_name}. Sa photo est aussi celle que vous voyez dans votre compte (liste des profils, choix du profil).</InfoTip></div>
            <ChildPhotoForm key={activeChild.patient_id} profile={activeChild} />
            <PatientHealthSettingsClient />
          </div>
          : <PersonalInformationSettings account={account} onSaved={(saved) => setAccount((current) => (current ? { ...current, ...saved } : current))} health birthRequired />}
        <div className="settings-modal-section"><div className="actions"><Link className="button" href="/patient/carnet">Gérer mes déclarations du carnet</Link></div></div>
      </SettingsModal>}

      {activeSection === "notifications" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><PushNotificationToggle /><div className="settings-modal-section"><PatientNotifications /></div></SettingsModal>}

      {activeSection === "recapitulatif-acces" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><PatientAccessSummarySettings /></SettingsModal>}


      {activeSection === "hors-connexion" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><OfflineDataToggle /></SettingsModal>}
      {activeSection === "proches" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section">
        <span className="eyebrow">Représentation explicite</span>
        <PatientRepresentationsSettingsClient />
      </div></SettingsModal>}

      {activeSection === "proches-de-confiance" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section">
        <span className="eyebrow">Délégation limitée et révocable</span>
        <TrustedContactDelegationClient />
      </div></SettingsModal>}

      {activeSection === "compte" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section">
        <span className="eyebrow">Préférences personnelles</span><p className="muted">Vos choix d’apparence sont enregistrés sur votre compte et vous suivent sur vos autres appareils.</p>
        <ThemeSettingsClient compact space="patient" />
      </div></SettingsModal>}

      {activeSection === "securite" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section">
        <span className="eyebrow">Accès au compte</span><LinkedProvidersSettingsClient nextPath="/patient/parametres" />
        <LogoutAllSetting disabled={signingOut} />
        <AccountActionRequestsSettingsClient isPrivileged={account.is_privileged} />
      </div></SettingsModal>}

      {activeSection === "en-savoir-plus" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><SettingsMoreSection /></SettingsModal>}
      {activeSection === "avis" && <SettingsModal title={titleFor(activeSection)} onClose={() => setActiveSection(null)}><div className="settings-modal-section"><span className="eyebrow">Amélioration continue</span><p className="muted">Votre retour aide l’équipe <span className="notranslate" translate="no">Mon E‑Carnet</span> à améliorer l’application. N’indiquez aucune information personnelle ou médicale.</p><LandingFeedbackWidget inline /></div></SettingsModal>}
    </div>
  );
}
