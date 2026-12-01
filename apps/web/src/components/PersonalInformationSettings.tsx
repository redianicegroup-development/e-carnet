"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPatch } from "../infrastructure/api/client";
import { AvatarPicker } from "./AvatarPicker";
import { useOutcome } from "./modal/OutcomeProvider";
import { InfoTip } from "./ui/InfoTip";

export type PersonalAccount = { first_name: string; last_name: string; email: string; avatar_url: string };

type PatientProfile = {
  phone: string;
  birth_date: string | null;
  gender: string;
  address: string;
  coverage_provider: string;
  coverage_number: string;
  coverage_expiry: string | null;
};
type Form = { birth_date: string; phone: string; gender: string; address: string; coverage_provider: string; coverage_number: string; coverage_expiry: string };
const EMPTY: Form = { birth_date: "", phone: "", gender: "", address: "", coverage_provider: "", coverage_number: "", coverage_expiry: "" };
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : "");
const toForm = (profile: PatientProfile): Form => ({ birth_date: day(profile.birth_date), phone: profile.phone ?? "", gender: profile.gender ?? "", address: profile.address ?? "", coverage_provider: profile.coverage_provider ?? "", coverage_number: profile.coverage_number ?? "", coverage_expiry: day(profile.coverage_expiry) });
const initialsOf = (account: PersonalAccount) => `${account.first_name?.[0] ?? ""}${account.last_name?.[0] ?? ""}`.toUpperCase() || "EC";

/** Date de naissance plausible : pas dans le futur, pas avant 1900. Renvoie le message à montrer, ou "" si tout va bien. */
export function birthDateProblem(value: string): string {
  if (!value) return "";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime()) || date.getFullYear() < 1900 || date.getTime() > Date.now()) return "Entrez une date de naissance valide : ni dans le futur, ni avant 1900.";
  return "";
}

/* « Mes informations personnelles » : une seule fenêtre pour tous les espaces. Nom, prénom, date de naissance et photo partout ;
   `health` ajoute, pour le patient, les informations de santé déclaratives (téléphone, adresse, couverture santé), fusionnées ici.
   Un seul bouton « Enregistrer » ; le résultat s'affiche dans le modal commun (réussite ou échec, avec ce qui a été enregistré ou non). */
export function PersonalInformationSettings({ account, onSaved, health = false, birthRequired = false }: {
  account: PersonalAccount;
  onSaved?: (account: PersonalAccount) => void;
  health?: boolean;
  /** Patient et professionnel ont donné leur date de naissance à l'inscription : elle ne peut pas être effacée. */
  birthRequired?: boolean;
}) {
  const outcome = useOutcome();
  const [firstName, setFirstName] = useState(account.first_name ?? "");
  const [lastName, setLastName] = useState(account.last_name ?? "");
  const [avatar, setAvatar] = useState(account.avatar_url ?? "");
  const [avatarChanged, setAvatarChanged] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let active = true;
    apiGet<PatientProfile>("/api/v1/patient/profile/")
      .then((profile) => { if (active) { setForm(toForm(profile)); setLoaded(true); } })
      .catch((error: unknown) => { if (active) setProblem(error instanceof Error ? error.message : "Impossible de charger vos informations."); });
    return () => { active = false; };
  }, []);

  const set = (key: keyof Form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const locked = busy || !loaded;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const first = firstName.trim();
    const last = lastName.trim();
    const issue = !first || !last ? "Le prénom et le nom sont obligatoires." : birthDateProblem(form.birth_date) || (birthRequired && !form.birth_date ? "La date de naissance est obligatoire." : "");
    setProblem(issue);
    if (issue) { void outcome.error({ title: "Informations non enregistrées", message: issue, note: "Rien n’a été modifié." }); return; }
    setBusy(true);
    let identitySaved = false;
    try {
      const image = !avatarChanged ? {} : avatar.startsWith("data:image/webp;base64,") ? { avatar_data: avatar, avatar_url: "" } : { avatar_data: "", avatar_url: avatar };
      const saved = await apiPatch<PersonalAccount>("/api/v1/identity/me/profile/", { first_name: first, last_name: last, ...image });
      identitySaved = true;
      setAvatar(saved.avatar_url ?? "");
      setAvatarChanged(false);
      onSaved?.({ ...account, ...saved });
      const body = health
        ? { birth_date: form.birth_date || null, phone: form.phone, gender: form.gender, address: form.address, coverage_provider: form.coverage_provider, coverage_number: form.coverage_number, coverage_expiry: form.coverage_expiry || null }
        : { birth_date: form.birth_date || null };
      const profile = await apiPatch<PatientProfile>("/api/v1/patient/profile/", body);
      setForm(toForm(profile));
      window.dispatchEvent(new Event("ecarnet:professional-updated")); // l'en-tête reprend le nouveau nom
      void outcome.success({ title: "Informations enregistrées", message: health ? "Votre identité et vos informations déclaratives sont à jour dans votre carnet." : "Votre nom, votre date de naissance et votre photo sont à jour.", note: health ? "Ces informations restent déclaratives : elles ne sont pas vérifiées par un professionnel." : undefined });
    } catch (error) {
      void outcome.failure(error, identitySaved
        ? { title: "Enregistrement incomplet", fallback: "Votre nom et votre photo sont enregistrés, mais pas la date de naissance ni les autres informations. Corrigez-les puis réessayez.", note: "Rien d’autre n’a été modifié." }
        : { title: "Informations non enregistrées", fallback: "L’enregistrement a échoué. Rien n’a été modifié : vos saisies sont conservées à l’écran, réessayez dans un instant." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings-form settings-modal-section" onSubmit={submit}>
      <div className="settings-form__heading">
        <span className="eyebrow">Mon identité</span>
        <InfoTip label="Plus d’informations : identité">Votre nom et votre photo sont rattachés à votre compte <span className="notranslate" translate="no">Mon E‑Carnet</span>. Ils apparaissent dans votre espace et sur ce que vous signez ou partagez.</InfoTip>
      </div>
      <div className="auth-name-grid">
        <label className="field"><span>Prénom</span><input name="first_name" required autoComplete="given-name" maxLength={80} value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={busy} /></label>
        <label className="field"><span>Nom</span><input name="last_name" required autoComplete="family-name" maxLength={80} value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={busy} /></label>
      </div>
      <label className="field"><span>Date de naissance</span><input type="date" name="birth_date" autoComplete="bday" max={new Date().toISOString().slice(0, 10)} value={form.birth_date} onChange={(event) => set("birth_date", event.target.value)} disabled={locked} /></label>
      <label className="field"><span>Photo de profil</span><AvatarPicker value={avatar} onChange={(value) => { setAvatar(value); setAvatarChanged(true); }} fallback={initialsOf(account)} disabled={busy} /><small className="muted">Touchez la photo pour en choisir une nouvelle.</small></label>

      {health && <>
        <div className="settings-form__heading">
          <h3>Santé déclarative</h3>
          <InfoTip label="Plus d’informations : santé déclarative">Ces renseignements restent déclaratifs : ils ne sont pas présentés comme vérifiés par un professionnel. Les allergies, antécédents et traitements se gèrent dans « Ce que je déclare ».</InfoTip>
        </div>
        <div className="settings-form-grid">
          <label className="field"><span>Téléphone</span><input autoComplete="tel" value={form.phone} onChange={(event) => set("phone", event.target.value)} disabled={locked} /></label>
          <label className="field"><span>Genre (facultatif)</span><select value={form.gender} onChange={(event) => set("gender", event.target.value)} disabled={locked}><option value="">Non renseigné</option><option value="female">Femme</option><option value="male">Homme</option><option value="other">Autre</option><option value="prefer_not_to_say">Préfère ne pas préciser</option></select></label>
          <label className="field settings-form-grid__wide"><span>Adresse</span><input autoComplete="street-address" value={form.address} onChange={(event) => set("address", event.target.value)} disabled={locked} /></label>
        </div>
        <h3>Couverture santé <span className="muted">(facultatif)</span></h3>
        <div className="settings-form-grid">
          <label className="field"><span>Organisme</span><input value={form.coverage_provider} onChange={(event) => set("coverage_provider", event.target.value)} disabled={locked} /></label>
          <label className="field"><span>Numéro de couverture</span><input value={form.coverage_number} onChange={(event) => set("coverage_number", event.target.value)} disabled={locked} /></label>
          <label className="field"><span>Date d’expiration</span><input type="date" value={form.coverage_expiry} onChange={(event) => set("coverage_expiry", event.target.value)} disabled={locked} /></label>
        </div>
      </>}

      <div className="actions"><button className="button primary" type="submit" disabled={locked}>{busy ? "Enregistrement…" : "Enregistrer mes informations"}</button></div>
      {problem && <p className="notice error" role="alert">{problem}</p>}
    </form>
  );
}
