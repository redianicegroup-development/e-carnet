"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, apiGet, apiPatch } from "../infrastructure/api/client";
import { AvatarPicker } from "./AvatarPicker";
import { EstablishmentLocationField, type LocationFields } from "./EstablishmentLocationField";
import { EstablishmentSealFields, useEstablishmentSealsDraft } from "./EstablishmentSeals";
import { useOutcome } from "./modal/OutcomeProvider";

/* Formulaire unique de la structure, utilisé à trois endroits : la fiche d'onboarding (« all »), « Informations administratives »
   (« identity ») et « Coordonnées » (« contact ») des paramètres. Une seule source pour les règles :
   - modifiables : logo, nom (pré‑rempli, tout renommage est daté et visible de l'équipe), type, ville, adresse / BP (facultative), téléphone ;
   - verrouillés : l'e‑mail (celui du compte avec lequel l'accès a été ouvert) et le responsable.
   Laboratoire interne d'un établissement : le type est verrouillé (« Laboratoire »), l'établissement qui a demandé le rattachement remplace le
   responsable, et le code interne n'est jamais montré. Dans la fiche d'onboarding (« all »), aucune structure ne voit son code interne. */
export type EstablishmentProfile = {
  id: string;
  name: string;
  responsible_name: string;
  internal_code: string | null;
  establishment_type: string;
  city: string;
  address: string;
  phone: string;
  email: string;
  logo: string;
  status: string;
  updated_at: string | null;
  name_updated_at: string | null;
  original_name: string;
  profile_complete: boolean;
  /** Laboratoire interne d'un établissement (voir `Establishment.is_laboratory`). */
  is_laboratory?: boolean;
  /** Nom de l'établissement qui a demandé le rattachement du laboratoire ; vide pour une structure ordinaire. */
  parent_name?: string;
  locked_fields?: string[];
  /** Cachet et signature de la structure déposés (jamais l'image ni son identifiant : elles se lisent par la route privée de l'administrateur). */
  stamp_uploaded?: boolean;
  signature_uploaded?: boolean;
} & LocationFields;
export type EditorScope = "all" | "identity" | "contact";
type Load = { status: "loading" } | { status: "error"; message: string; unauthorized: boolean } | { status: "ready"; profile: EstablishmentProfile };
type Values = { name: string; establishment_type: string; city: string; address: string; phone: string };

export const ESTABLISHMENT_TYPES = ["Clinique", "Hôpital", "Centre de santé", "Cabinet médical", "Laboratoire", "Pharmacie", "Autre"];
export const establishmentInitials = (name: string) => name.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "ET";
const when = (value: string | null) => (value ? new Date(value).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" }) : "");

type Props = {
  scope: EditorScope;
  /** Sans identifiant, la structure active du compte est chargée. */
  establishmentId?: string;
  submitLabel?: string;
  /** Appelé après chaque enregistrement réussi ; `wasComplete` = la fiche était déjà complète avant (sert à l'enchaînement d'onboarding). */
  onSaved?: (profile: EstablishmentProfile, wasComplete: boolean) => void;
  onLoaded?: (profile: EstablishmentProfile) => void;
  onUnauthorized?: () => void;
  footer?: ReactNode;
};

export function EstablishmentProfileEditor({ scope, establishmentId, submitLabel = "Enregistrer", onSaved, onLoaded, onUnauthorized, footer }: Props) {
  const outcome = useOutcome();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [values, setValues] = useState<Values>({ name: "", establishment_type: ESTABLISHMENT_TYPES[0], city: "", address: "", phone: "" });
  const [logo, setLogo] = useState("");
  const [logoChanged, setLogoChanged] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Cachet et signature de la structure (« Informations administratives » seulement) : enregistrés avec le même bouton que l'identité.
  const seals = useEstablishmentSealsDraft(load.status === "ready" ? load.profile.id : "", {
    stamp_uploaded: load.status === "ready" ? Boolean(load.profile.stamp_uploaded) : false,
    signature_uploaded: load.status === "ready" ? Boolean(load.profile.signature_uploaded) : false,
  });

  useEffect(() => {
    let active = true;
    async function fetchProfile() {
      let id = establishmentId;
      if (!id) {
        const items = await apiGet<{ id: string; status: string }[]>("/api/v1/establishments/");
        const own = items.find((item) => item.status === "active");
        if (!own) throw new Error("Aucun établissement actif n’est lié à ce compte.");
        id = own.id;
      }
      return apiGet<EstablishmentProfile>(`/api/v1/establishments/${id}/profile/`);
    }
    fetchProfile()
      .then((profile) => {
        if (!active) return;
        setValues({ name: profile.name, establishment_type: profile.establishment_type || ESTABLISHMENT_TYPES[0], city: profile.city, address: profile.address, phone: profile.phone });
        setLogo(profile.logo);
        setLogoChanged(false);
        setLoad({ status: "ready", profile });
        onLoaded?.(profile);
      })
      .catch((reason) => {
        if (!active) return;
        const unauthorized = reason instanceof ApiError && reason.status === 401;
        if (unauthorized) onUnauthorized?.();
        setLoad({ status: "error", unauthorized, message: reason instanceof Error ? reason.message : "Fiche indisponible." });
      });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chargement unique ; les rappels du parent sont lus au moment de l'appel
  }, [establishmentId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (load.status !== "ready") return;
    setBusy(true);
    setError("");
    setMessage("");
    const wasComplete = load.profile.profile_complete;
    const body: Record<string, string> = {};
    if (scope !== "contact") { body.name = values.name; body.establishment_type = values.establishment_type; }
    if (scope !== "identity") { body.city = values.city; body.address = values.address; body.phone = values.phone; }
    // Le logo n'est envoyé que s'il a changé : une URL déjà enregistrée ne se renvoie pas.
    if (scope !== "contact" && logoChanged) body.logo = logo;
    try {
      const saved = await apiPatch<EstablishmentProfile>(`/api/v1/establishments/${load.profile.id}/profile/`, body);
      setLoad({ status: "ready", profile: saved });
      setValues({ name: saved.name, establishment_type: saved.establishment_type || ESTABLISHMENT_TYPES[0], city: saved.city, address: saved.address, phone: saved.phone });
      setLogo(saved.logo);
      setLogoChanged(false);
      setMessage(`Enregistré le ${when(saved.updated_at)}. L’équipe Mon E‑Carnet voit cette mise à jour.`);
      window.dispatchEvent(new Event("ecarnet:establishment-updated")); // le header et la sidebar reprennent le nouveau logo
      onSaved?.(saved, wasComplete);
      // Dans l'inscription, la fiche qui vient de se compléter fait avancer la page toute seule : pas de modal de réussite à ce moment-là.
      const moves = scope === "all" && !wasComplete && saved.profile_complete;
      const label = scope === "contact" ? "Coordonnées enregistrées" : "Fiche enregistrée";
      if (scope === "identity" && seals.changed) {
        // La fiche est déjà enregistrée : un dépôt refusé (fichier illisible, stockage injoignable) se signale sans rien défaire.
        try {
          await seals.upload();
          setMessage(`Enregistré le ${when(saved.updated_at)}. Le cachet et la signature seront apposés sur les prochaines consultations et ordonnances.`);
          void outcome.success({ title: "Identité, cachet et signature enregistrés", message: "La fiche de l’établissement est à jour.", note: "Le cachet et la signature seront apposés sur les prochaines consultations et ordonnances." });
        } catch (reason) {
          setError(reason instanceof Error ? `L’identité est enregistrée, mais pas le cachet ou la signature : ${reason.message}` : "L’identité est enregistrée, mais pas le cachet ou la signature.");
          setMessage("");
          void outcome.failure(reason, { title: "Cachet ou signature non enregistrés", fallback: "L’identité de l’établissement est enregistrée, mais pas le cachet ni la signature. Vérifiez l’image puis réessayez.", note: "Rien n’a été défait : seule la fiche est à jour." });
        }
      } else if (!moves) {
        void outcome.success({ title: label, message: "Les modifications sont enregistrées.", note: "L’équipe Mon E‑Carnet voit cette mise à jour." });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Enregistrement impossible.");
      void outcome.failure(reason, { title: "Fiche non enregistrée", fallback: "L’enregistrement a échoué. Vos modifications sont conservées à l’écran : réessayez dans un instant." });
    } finally {
      setBusy(false);
    }
  }

  if (load.status === "loading") return <p className="muted" role="status">Chargement…</p>;
  if (load.status === "error") return <p className="notice error" role="alert">{load.message}</p>;

  const { profile } = load;
  const set = (key: keyof Values, value: string) => setValues((current) => ({ ...current, [key]: value }));
  const identity = scope !== "contact";
  const contact = scope !== "identity";
  const renamed = Boolean(profile.name_updated_at && profile.original_name);
  const lab = Boolean(profile.is_laboratory);
  const typeLocked = lab || Boolean(profile.locked_fields?.includes("establishment_type"));
  // Le code interne est un repère de l'équipe : jamais dans l'onboarding, ni pour un laboratoire.
  const showInternalCode = scope === "identity" && !lab;

  return (
    <form className="grid establishment-editor" onSubmit={submit}>
      {identity && <>
        <div className="establishment-editor__logo">
          <AvatarPicker subject="logo" value={logo} onChange={(value) => { setLogo(value); setLogoChanged(true); }} fallback={establishmentInitials(values.name || profile.name)} disabled={busy} />
          <p className="muted">Logo de votre structure (facultatif). Touchez-le pour le changer ; il s’affiche dans votre espace et pour l’équipe <span className="notranslate" translate="no">Mon E‑Carnet</span>.</p>
        </div>
        <label className="field"><span>{lab ? "Nom du laboratoire" : "Nom de l’établissement"}</span>
          <input required minLength={2} maxLength={180} autoComplete="organization" value={values.name} onChange={(event) => set("name", event.target.value)} disabled={busy} />
          <small className="muted">{lab ? "Pré‑rempli d’après votre établissement. Si vous le modifiez, l’équipe en est informée (ancien nom et date conservés)." : "Pré‑rempli avec le nom vérifié par l’équipe. Si vous le modifiez, l’équipe en est informée (ancien nom et date conservés)."}</small>
        </label>
        <label className="field"><span>{typeLocked ? "Type de structure (verrouillé)" : "Type de structure"}</span>
          <select required value={values.establishment_type} onChange={(event) => set("establishment_type", event.target.value)} disabled={busy || typeLocked} aria-readonly={typeLocked || undefined}>
            {[...new Set([values.establishment_type, ...(typeLocked ? [] : ESTABLISHMENT_TYPES)])].filter(Boolean).map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
      </>}

      {contact && <>
        <div className="field-row">
          <label className="field"><span>Ville</span><input required maxLength={120} autoComplete="address-level2" value={values.city} onChange={(event) => set("city", event.target.value)} disabled={busy} /></label>
          <label className="field"><span>Téléphone</span><input required type="tel" inputMode="tel" maxLength={32} autoComplete="tel" placeholder="+225 07 00 00 00 00" value={values.phone} onChange={(event) => set("phone", event.target.value)} disabled={busy} /></label>
        </div>
        <label className="field"><span>Adresse ou BP (facultatif)</span><input maxLength={240} autoComplete="street-address" value={values.address} onChange={(event) => set("address", event.target.value)} disabled={busy} /></label>
        {!lab && <EstablishmentLocationField variant={scope === "all" ? "onboarding" : "settings"} profile={profile} onProfileChange={(saved) => setLoad({ status: "ready", profile: saved })} disabled={busy} />}
        <label className="field"><span>E‑mail de la structure (verrouillé)</span>
          <input type="email" value={profile.email} readOnly aria-readonly="true" autoComplete="off" />
          <small className="muted">C’est l’e‑mail du compte avec lequel votre accès a été ouvert : il ne se modifie pas ici.</small>
        </label>
        {lab
          ? <label className="field"><span>Établissement (verrouillé)</span>
            <input value={profile.parent_name || "—"} readOnly aria-readonly="true" autoComplete="off" />
            <small className="muted">C’est l’établissement qui a demandé le rattachement de votre laboratoire.</small>
          </label>
          : <label className="field"><span>Responsable (verrouillé)</span><input value={profile.responsible_name || "—"} readOnly aria-readonly="true" autoComplete="off" /></label>}
      </>}

      {identity && scope === "identity" && !lab && <EstablishmentSealFields draft={seals} />}

      <dl className="settings-details establishment-editor__meta">
        {showInternalCode && <div><dt>Code interne</dt><dd>{profile.internal_code ?? "Attribué après activation"}</dd></div>}
        {renamed && <div><dt>Nom vérifié à l’origine</dt><dd>{profile.original_name}</dd></div>}
        {profile.updated_at && <div><dt>Dernière mise à jour</dt><dd>{when(profile.updated_at)}</dd></div>}
      </dl>

      <button className={identity && scope === "identity" && seals.changed ? "button primary button--sticky-save" : "button primary"} type="submit" disabled={busy}>{busy ? "Enregistrement…" : submitLabel}</button>
      {footer}
      <p className="notice" role="status" aria-live="polite" hidden={!message}>{message}</p>
      <p className="notice error" role="alert" hidden={!error}>{error}</p>
    </form>
  );
}
