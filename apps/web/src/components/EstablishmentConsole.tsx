"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "../infrastructure/api/client";
import { AvatarBadge, displayName, useSpaceAccount } from "./shell/SpaceShell";
import { EstablishmentLogo } from "./EstablishmentLogo";
import "./establishment-logo.css";
import { useConfirm } from "./modal/ConfirmProvider";
import { OutcomeDialog, type OutcomeDialogProps } from "./modal/OutcomeDialog";
import { RevocationReasonDialog } from "./modal/RevocationReasonDialog";
import { useNewNotifications } from "./notifications/notification-events";
import { Icon } from "./ui/Icon";
import { Profile, ProfileGrid } from "./ui/Profile";
import type { ProfileRow } from "./ui/ProfileSheet";
import "./join-codes.css";
import { PageHeader } from "./ui/PageHeader";
import { EstablishmentKpis } from "./EstablishmentKpis";
import { EstablishmentDashboard } from "./EstablishmentDashboard";
import { CollapsibleSection } from "./ui/CollapsibleSection";
import { EstablishmentJoinCodes } from "./EstablishmentJoinCodes";
import { EstablishmentLaboratories } from "./EstablishmentLaboratories";
import { splitFullName } from "../lib/join-codes";
import { usePilotOpen } from "./shell/usePilot";
import { SpaceBanner } from "./SpaceBanner";

type Establishment = { id: string; name: string; city: string; is_laboratory?: boolean; logo?: string | null; status: "pending" | "active" | "suspended" | "rejected" | string };
type Membership = { id: string; status: "pending" | "active" | "refused" | "suspended" | string; professional_name?: string; professional_first_name?: string; professional_last_name?: string; professional_email?: string; professional_avatar_url?: string; professional_title?: string; professional_specialty?: string; professional_age?: number | null; requested_at?: string | null; reviewed_at?: string | null };
type OpeningSummary = { opening_id: string; reason_label: string; opened_at: string; status: string };
type AppointmentSummary = { id: string; starts_at: string; ends_at: string | null; status: string };
type Data = { establishment: Establishment | null; memberships: Membership[]; activeJoinCodeCount: number; openings: OpeningSummary[]; appointments: AppointmentSummary[] };

async function fetchConsole(): Promise<Data> {
  const items = await apiGet<Establishment[]>("/api/v1/establishments/");
  const establishment = items[0] ?? null;
  const memberships = establishment && establishment.status === "active" ? await apiGet<Membership[]>(`/api/v1/establishments/${establishment.id}/memberships/`) : [];
  const count = establishment && establishment.status === "active" ? await apiGet<{ count: number }>(`/api/v1/establishments/${establishment.id}/join-codes/active-count/`) : { count: 0 };
  const openings = establishment && establishment.status === "active" ? await apiGet<OpeningSummary[]>(`/api/v1/establishments/${establishment.id}/openings/`) : [];
  const appointments = establishment && establishment.status === "active" ? await apiGet<AppointmentSummary[]>(`/api/v1/patient/care/establishment/${establishment.id}/appointments/`) : [];
  return { establishment, memberships, activeJoinCodeCount: count.count, openings, appointments };
}

function useConsole() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    fetchConsole()
      .then((value) => { if (active) { setData(value); setError(""); } })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Espace établissement indisponible."); });
    return () => { active = false; };
  }, [tick]);
  const reload = useCallback(async () => { setTick((value) => value + 1); }, []);
  return { data, error, reload };
}

function MemberAvatar({ member, size = 44 }: { member: Membership; size?: number }) {
  return <AvatarBadge size={size} account={{ ...splitFullName(member.professional_name), email: member.professional_email ?? "", avatar_url: member.professional_avatar_url ?? "" }} />;
}

/* Équipe : une photo par médecin ; un clic ouvre sa fiche (nom, prénoms, métier, âge) avec la possibilité de révoquer le rattachement.
   Même composant « Profil » que partout ailleurs : la fiche et ses boutons viennent de ui/Profile. */
function MemberProfile({ member, busy, onRevoke }: { member: Membership; busy: boolean; onRevoke: () => void }) {
  const names = splitFullName(member.professional_name);
  const lastName = member.professional_last_name || names.last_name;
  const firstName = member.professional_first_name || names.first_name;
  const job = [member.professional_title, member.professional_specialty].filter(Boolean).join(" · ");
  const rows: ProfileRow[] = [
    { label: "Nom", value: lastName || "Non renseigné" },
    { label: "Prénoms", value: firstName || "Non renseigné" },
    { label: "Métier", value: job || "Non renseigné" },
    { label: "Âge", value: typeof member.professional_age === "number" ? `${member.professional_age} an${member.professional_age > 1 ? "s" : ""}` : "Non renseigné" },
  ];
  return <Profile
    variant="photo"
    size={64}
    name={member.professional_name || "Médecin"}
    avatar={(size) => <MemberAvatar member={member} size={size} />}
    rows={rows}
    actions={[{ label: "Révoquer", tone: "danger", disabled: busy, onClick: ({ close }) => { close(); onRevoke(); } }]}
  />;
}

/* Demande de rattachement en attente : la même photo ronde que les médecins, « En attente » dessous et un point jaune sur la photo.
   Au toucher, la fiche s'ouvre avec quelques informations et les boutons Refuser / Confirmer (la décision, puis un modal de résultat). */
function PendingProfile({ member, busy, onDecide }: { member: Membership; busy: boolean; onDecide: (decision: "approve" | "refuse") => void }) {
  const names = splitFullName(member.professional_name);
  const lastName = member.professional_last_name || names.last_name;
  const firstName = member.professional_first_name || names.first_name;
  const job = [member.professional_title, member.professional_specialty].filter(Boolean).join(" · ");
  const rows: ProfileRow[] = [
    { label: "Nom", value: lastName || "Non renseigné" },
    { label: "Prénoms", value: firstName || "Non renseigné" },
    { label: "Métier", value: job || "Non renseigné" },
    { label: "E‑mail", value: member.professional_email || "Non communiqué" },
  ];
  return <Profile
    variant="tile"
    size={64}
    name={member.professional_name || "Médecin"}
    label="En attente"
    status={{ label: "En attente de rattachement", tone: "warn" }}
    avatar={(size) => <MemberAvatar member={member} size={size} />}
    rows={rows}
    note="Cette personne a saisi votre code médecin. Confirmez pour la rattacher à l’établissement, ou refusez."
    actions={[
      { label: "Refuser", tone: "danger", disabled: busy, onClick: ({ close }) => { close(); onDecide("refuse"); } },
      { label: "Confirmer", tone: "primary", disabled: busy, onClick: ({ close }) => { close(); onDecide("approve"); } },
    ]}
  />;
}

function NoEstablishment() {
  return (
    <section className="card establishment-empty">
      <span className="establishment-welcome__icon"><Icon name="building" size={26} /></span>
      <h2>Aucun établissement n’est rattaché à ce compte</h2>
      <p className="muted">L’ouverture est gérée par l’équipe <span className="notranslate" translate="no">Mon E‑Carnet</span>. Le guide explique les étapes.</p>
      <div className="actions"><Link className="button" href="/aide#establishment">Guide établissement</Link><Link className="button" href="/">Retour à l’accueil</Link></div>
    </section>
  );
}

function Pending({ establishment }: { establishment: Establishment }) {
  return (
    <section className="card alert-card" aria-live="polite">
      <h2>{establishment.status === "suspended" ? "Espace établissement suspendu" : establishment.status === "rejected" ? "Demande non retenue" : "Votre structure n’est pas encore activée"}</h2>
      <p>{establishment.status === "suspended" ? "Les actions de gestion et l’accès aux dossiers sont bloqués pour le moment. Contactez l’équipe Mon E‑Carnet." : establishment.status === "rejected" ? "Votre demande n’a pas été retenue. L’équipe peut vous en expliquer les raisons." : "Notre équipe examine votre demande. Vous pourrez ensuite remettre un code à vos médecins."}</p>
    </section>
  );
}

export function EstablishmentConsole({ view }: { view: "home" | "requests" | "doctors" }) {
  const account = useSpaceAccount();
  // Pilotes : laboratoires et ouvertures de dossier (pilote 3), rendez-vous (pilote 2). Fermés, le serveur renvoie des listes vides.
  const pilotOpen = usePilotOpen();
  const { data, error, reload } = useConsole();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const [revokeTarget, setRevokeTarget] = useState<Membership | null>(null);
  const [outcome, setOutcome] = useState<Omit<OutcomeDialogProps, "onClose"> | null>(null);
  // Une demande qui arrive (ou une décision prise depuis un autre appareil) apparaît sans recharger la page.
  useNewNotifications(({ kinds }) => { if (kinds.some((kind) => kind.startsWith("membership."))) void reload(); });

  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!data) return <div className="skeleton" role="status"><span className="sr-only">Chargement…</span><i /><i /></div>;
  const { establishment, memberships, activeJoinCodeCount, openings, appointments } = data;
  if (!establishment) return <NoEstablishment />;
  // PRO-21 : un laboratoire a son propre espace (/laboratoire), où le shell l'envoie ; ceci ne sert que si l'on arrive ici autrement.
  if (establishment.is_laboratory) return <section className="notice" role="status"><strong>{establishment.name}</strong> est un laboratoire : son espace est <Link href="/laboratoire">l’espace laboratoire</Link>.</section>;
  const active = establishment.status === "active";
  const pending = memberships.filter((item) => item.status === "pending");
  const doctors = memberships.filter((item) => item.status === "active");

  /* Décision sur une demande : « Confirmer » part directement (la fiche de la personne est déjà l'étape de vérification) ; « Refuser » demande
     une confirmation. Dans les deux cas, un modal annonce le résultat : succès, ou l'erreur avec son motif (rien n'est alors modifié). */
  const decide = async (id: string, decision: "approve" | "refuse") => {
    const member = data.memberships.find((entry) => entry.id === id);
    const who = member?.professional_name || member?.professional_email || "ce médecin";
    const approve = decision === "approve";
    if (!approve) {
      const accepted = await confirm({
        title: "Refuser cette demande ?",
        message: `${who} ne sera pas rattaché(e) à ${establishment.name}.`,
        note: "Le médecin pourra refaire une demande avec un nouveau code.",
        confirmLabel: "Refuser la demande",
      });
      if (!accepted) return;
    }
    setBusy(true);
    setMessage("");
    try {
      await apiPost(`/api/v1/establishments/${establishment.id}/memberships/${id}/decision/`, { decision });
      setOutcome(approve
        ? { tone: "success", title: "Rattachement confirmé", message: `Vous avez accepté la demande : ${who} est rattaché(e) à ${establishment.name}.`, note: "Le médecin est prévenu tout de suite et ses onglets s’activent." }
        : { tone: "success", title: "Demande refusée", message: `Vous avez refusé la demande de ${who}.`, note: "Le médecin est prévenu. Il pourra refaire une demande avec un nouveau code." });
      await reload();
      window.dispatchEvent(new Event("ecarnet:membership-requests-changed"));
    } catch (reason) {
      setOutcome({
        tone: "error",
        title: approve ? "Rattachement impossible" : "Refus impossible",
        message: reason instanceof Error && reason.message ? reason.message : "L’action n’a pas abouti.",
        note: "Rien n’a été modifié : la demande reste en attente. Vous pouvez réessayer.",
      });
    } finally {
      setBusy(false);
    }
  };

  // Révocation avec motif obligatoire : le professionnel le lira à sa prochaine connexion (un push l'avertit sans le révéler).
  const submitRevoke = async (reason: string) => {
    if (!revokeTarget) return;
    await apiPost(`/api/v1/establishments/${establishment.id}/memberships/${revokeTarget.id}/terminate/`, { reason });
    setRevokeTarget(null);
    setMessage("Rattachement révoqué. Le professionnel verra le motif à sa prochaine connexion.");
    await reload();
  };

  const codeCard = <EstablishmentJoinCodes establishmentId={establishment.id} active={active} />;

  const requestRows = (
    <section className="card" aria-labelledby="requests-title">
      <div className="section-heading"><div><h2 id="requests-title">Demandes de rattachement</h2></div><span className="count-badge" aria-label={`${pending.length} en attente`}>{pending.length}</span></div>
      {pending.length === 0 ? <p className="empty">Aucune demande en attente.</p> : (
        <ProfileGrid label="Demandes de rattachement en attente">
          {pending.map((item) => <PendingProfile key={item.id} member={item} busy={busy} onDecide={(decision) => void decide(item.id, decision)} />)}
        </ProfileGrid>
      )}
    </section>
  );

  const doctorRows = (
    <section className="card" aria-labelledby="doctors-title">
      <div className="section-heading"><div><h2 id="doctors-title">Médecins de l’établissement</h2></div><span className="count-badge">{doctors.length}</span></div>
      {doctors.length === 0 && pending.length === 0 ? <p className="empty">Aucun médecin rattaché pour le moment.</p> : (
        <ProfileGrid label="Médecins de l’établissement">
          {doctors.map((item) => <MemberProfile key={item.id} member={item} busy={busy} onRevoke={() => setRevokeTarget(item)} />)}
          {pending.map((item) => <PendingProfile key={item.id} member={item} busy={busy} onDecide={(decision) => void decide(item.id, decision)} />)}
        </ProfileGrid>
      )}
      {revokeTarget && <RevocationReasonDialog title="Révoquer ce médecin ?" message={`${revokeTarget.professional_name || "Ce médecin"} ne pourra plus travailler au nom de ${establishment.name}.`} note="Les dossiers et les traces existants sont conservés." confirmLabel="Révoquer" onSubmit={submitRevoke} onCancel={() => setRevokeTarget(null)} />}
    </section>
  );

  const status = <><p className="status" role="status" aria-live="polite">{message}</p>{outcome && <OutcomeDialog {...outcome} onClose={() => setOutcome(null)} />}</>;

  /* Même présentation en tuiles que les espaces patient et professionnel (section-grid + CollapsibleSection). */
  if (view === "requests") return <div className="stack-lg"><PageHeader eyebrow={establishment.name} title="Demandes" lead="Confirmez ou refusez les médecins qui saisissent votre code." />{!active && <Pending establishment={establishment} />}<div className="section-grid"><CollapsibleSection title="Demandes de rattachement" solo initiallyOpen={pending.length > 0} count={pending.length} icon="document" hint={pending.length ? `${pending.length} en attente` : "Aucune en attente"}>{requestRows}</CollapsibleSection>{active && pilotOpen("laboratory") && <CollapsibleSection title="Laboratoires" solo icon="document" hint="Résultats d’examens"><EstablishmentLaboratories establishmentId={establishment.id} /></CollapsibleSection>}</div>{status}</div>;
  if (view === "doctors") return <div className="stack-lg"><PageHeader eyebrow={establishment.name} title="Médecins" lead="Touchez une photo pour voir la fiche." /><div className="section-grid"><CollapsibleSection title="Codes médecin" icon="qr" hint="Valables 48 h">{codeCard}</CollapsibleSection><CollapsibleSection title="Médecins de l’établissement" solo initiallyOpen icon="users" hint={`${doctors.length} rattaché${doctors.length > 1 ? "s" : ""}`}>{doctorRows}</CollapsibleSection></div>{status}</div>;

  return (
    <div className="stack-lg">
      <div className="greeting"><EstablishmentLogo logo={establishment.logo} name={establishment.name} size={56} /><div className="greeting__text"><small>{establishment.name} · {establishment.city}</small><h1>{account ? displayName(account) : "Administrateur"}</h1></div></div>
      {!active && <Pending establishment={establishment} />}
      {active && <EstablishmentDashboard establishmentName={establishment.name} memberships={memberships} activeJoinCodeCount={activeJoinCodeCount} appointments={appointments} openingCount={openings.length} />}
      {active && <EstablishmentKpis memberships={memberships} activeJoinCodeCount={activeJoinCodeCount} showCards={false} />}
      <SpaceBanner />
      {active && <div className="section-grid">
        {pilotOpen("record_opening") && <CollapsibleSection title="Ouvertures récentes" solo icon="eye" hint="Dossiers ouverts par l’établissement"><section className="card" aria-labelledby="openings-list-title"><div className="section-heading"><div><h2 id="openings-list-title">Ouvertures récentes</h2></div></div>{openings.length === 0 ? <p className="empty">Aucune ouverture enregistrée.</p> : <ul className="stack">{openings.map((item) => <li className="record" key={item.opening_id}><strong>{item.reason_label}</strong><p className="muted">Depuis le {new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.opened_at))} · {item.status}</p></li>)}</ul>}</section></CollapsibleSection>}
        {pilotOpen("appointments") && <CollapsibleSection title="Rendez-vous" solo icon="clock" hint="Pris dans l’établissement"><section className="card" aria-labelledby="appointments-list-title"><div className="section-heading"><div><h2 id="appointments-list-title">Rendez-vous</h2></div></div>{appointments.length === 0 ? <p className="empty">Aucun rendez-vous.</p> : <ul className="stack">{appointments.map((item) => <li className="record" key={item.id}><strong>{new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.starts_at))}</strong><span className="badge">{item.status}</span></li>)}</ul>}</section></CollapsibleSection>}
        <CollapsibleSection title="Codes médecin" icon="qr" hint="Valables 48 h">{codeCard}</CollapsibleSection>
      </div>}
      {!active && <section className="card progress-card"><div className="section-heading"><div><h2>Activer l’espace établissement</h2></div></div><p className="muted">L’équipe <span className="notranslate" translate="no">Mon E‑Carnet</span> doit d’abord valider votre structure.</p><div className="progress-card__line" role="progressbar" aria-valuemin={0} aria-valuemax={2} aria-valuenow={establishment.status === "pending" ? 1 : 0}><span style={{ width: `${establishment.status === "pending" ? 50 : 0}%` }} /></div><div className="progress-card__meta"><span>{establishment.status === "pending" ? "Demande reçue" : "Fiche à préparer"}</span><Link className="text-link" href="/etablissement/parametres">Voir les paramètres</Link></div></section>}
      {!active && codeCard}
      {status}
      <section className="notice"><strong>Dossiers.</strong> Vous voyez les dossiers qui ont une pré-consultation clôturée ou une consultation dans votre établissement. Un médecin ne voit que le dossier que le patient l’a autorisé à ouvrir.</section>
    </div>
  );
}
