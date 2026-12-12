"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "../infrastructure/api/client";
import { PageHeader } from "./ui/PageHeader";
import type { IconName } from "./ui/Icon";
import { MedicalDocuments } from "./MedicalDocuments";
import { Vaccinations } from "./Vaccinations";
import { HealthMeasurements } from "./HealthMeasurements";
import { MedicationReminders } from "./MedicationReminders";
import { FollowUpPlans } from "./FollowUpPlans";
import { PatientAppointments } from "./PatientAppointments";
import { TileLink } from "./ui/CollapsibleSection";
import { useOutcome } from "./modal/OutcomeProvider";
import type { PilotFeature } from "../lib/pilot";
import { PatientAttestations } from "./PatientAttestations";
import { PatientCarnetExport } from "./PatientCarnetExport";
import { usePilotOpen } from "./shell/usePilot";
import { ALLERGY_NEGATION_MESSAGE, allergyStateLabel, isAllergyState, looksLikeAllergyNegation, type AllergyMode } from "../lib/allergy-rules";
import "./patient-allergy-choice.css";
import "./patient-carnet-pages.css";

type Declaration = { id: string; kind: string; label: string; details: string; provenance: { label: string } };
type Kind = "allergy" | "antecedent" | "treatment" | "blood_group" | "city" | "emergency_contact" | "height" | "weight";
type FormState = { kind: Kind; label: string; details: string };

const KINDS: Record<Kind, string> = { allergy: "Allergie", antecedent: "Antécédent", treatment: "Traitement", blood_group: "Groupe sanguin", city: "Ville", emergency_contact: "Contact d’urgence", height: "Taille", weight: "Poids" };
const BLOOD_GROUPS = ["A+", "A−", "B+", "B−", "AB+", "AB−", "O+", "O−", "Inconnu"];
/* Une seule valeur active à la fois : la nouvelle remplace l’ancienne (comme côté serveur, ClinicalDeclaration.SINGLETON_KINDS). */
const SINGLETON: Kind[] = ["blood_group", "city", "emergency_contact", "height", "weight"];
/* Ce que la carte d’urgence affiche : c’est ici, dans le carnet, qu’on le modifie. */
const CARD_FIELDS: { kind: Kind; label: string }[] = [
  { kind: "blood_group", label: "Groupe sanguin" },
  { kind: "city", label: "Ville" },
  { kind: "emergency_contact", label: "Contact d’urgence" },
];
const isKind = (value: string | null): value is Kind => !!value && value in KINDS;

export type CarnetSection = "carte" | "declarations" | "documents" | "vaccins" | "rappels" | "suivi" | "rendez-vous" | "export";
type CarnetEntry = { slug: CarnetSection; title: string; icon: IconName; hint: string; feature?: PilotFeature };
/* Chaque rubrique a sa page : /patient/carnet/<slug>. Les rubriques d'une fonction que le niveau de pilote n'ouvre pas encore disparaissent. */
const CARNET_SECTIONS: CarnetEntry[] = [
  { slug: "carte", title: "Informations de ma carte virtuelle", icon: "idcard", hint: "Ce que la carte d’urgence affiche : groupe sanguin, ville, contact d’urgence." },
  { slug: "declarations", title: "Déclarations et mesures de santé", icon: "pencil", hint: "Allergies, antécédents, traitements, mesures, et demandes d’attestation à un établissement." },
  { slug: "documents", title: "Mes documents", icon: "document", hint: "Ordonnances, résultats et autres documents de votre carnet." },
  { slug: "vaccins", title: "Mes vaccins", icon: "drop", hint: "Vaccins déclarés et confirmés par un professionnel.", feature: "vaccinations" },
  { slug: "rappels", title: "Rappels de médicaments", icon: "bell", hint: "Les prises du jour.", feature: "medication_reminders" },
  { slug: "suivi", title: "Mes plans de suivi", icon: "chart", hint: "Les plans prescrits par un médecin.", feature: "follow_up_plans" },
  { slug: "rendez-vous", title: "Rendez-vous", icon: "clock", hint: "Vos rendez-vous à venir.", feature: "appointments" },
  { slug: "export", title: "Exporter mon carnet", icon: "download", hint: "Excel ou PDF, sur la période de votre choix.", feature: "export" },
];

export function PatientCarnet({ section }: { section?: CarnetSection }) {
  const router = useRouter();
  const outcome = useOutcome();
  const pilotOpen = usePilotOpen();
  const [items, setItems] = useState<Declaration[] | null>(null);
  const [form, setForm] = useState<FormState>({ kind: "allergy", label: "", details: "" });
  const [allergyMode, setAllergyMode] = useState<AllergyMode>("listed");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const itemsRef = useRef<Declaration[] | null>(null);
  useEffect(() => { itemsRef.current = items; }, [items]);

  const current = (kind: Kind) => (items ?? []).find((item) => item.kind === kind);

  /** Ouvre le formulaire sur un type, avec la valeur actuelle pour les informations uniques (modifier plutôt que ressaisir). */
  function chooseKind(kind: Kind, source: Declaration[] | null = itemsRef.current) {
    const existing = SINGLETON.includes(kind) ? (source ?? []).find((item) => item.kind === kind) : undefined;
    setForm({ kind, label: existing?.label ?? "", details: existing?.details ?? "" });
    setMessage("");
  }

  const usesDeclarations = section === "carte" || section === "declarations";
  useEffect(() => {
    if (!section) {
      // Ancien lien « Modifier ma carte » (?ajouter=…) : il ouvre maintenant la page de la rubrique concernée.
      const wanted = new URLSearchParams(window.location.search).get("ajouter");
      if (isKind(wanted)) router.replace(`/patient/carnet/${CARD_FIELDS.some((field) => field.kind === wanted) ? "carte" : "declarations"}?ajouter=${wanted}`);
      return;
    }
    if (!usesDeclarations) return;
    let active = true;
    apiGet<Declaration[]>("/api/v1/patient/declarations/")
      .then((data) => {
        if (!active) return;
        setItems(data);
        // « Modifier ma carte » (Mon compte) arrive ici avec ?ajouter=city|emergency_contact|blood_group.
        const wanted = new URLSearchParams(window.location.search).get("ajouter");
        if (isKind(wanted)) {
          chooseKind(wanted, data);
          window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
        }
      })
      .catch((error) => { if (active) { setItems([]); setMessage(error instanceof Error ? error.message : "Impossible de charger le carnet."); } });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chargement unique à l'ouverture de la page
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const allergyState = form.kind === "allergy" && allergyMode !== "listed";
    const label = allergyState ? allergyStateLabel(allergyMode) : form.label.trim();
    if (!label) return;
    if (form.kind === "allergy" && !allergyState && looksLikeAllergyNegation(label)) { setMessage(ALLERGY_NEGATION_MESSAGE); return; }
    if (form.kind === "emergency_contact" && !form.details.trim()) { setMessage("Indiquez le téléphone du contact d’urgence."); return; }
    setBusy(true);
    setMessage("");
    try {
      const created = await apiPost<Declaration>("/api/v1/patient/declarations/", { kind: form.kind, label, details: allergyState ? "" : form.details.trim() });
      const replaces = SINGLETON.includes(form.kind) || allergyState;
      // Une vraie allergie remplace « Aucune allergie connue » / « Je ne sais pas » (l'API les annule), et inversement.
      const staleAllergyState = (item: Declaration) => created.kind === "allergy" && item.kind === "allergy" && isAllergyState(item.label) && item.label !== created.label;
      setItems((list) => [created, ...(list ?? []).filter((item) => item.id !== created.id && (!replaces || item.kind !== form.kind) && !staleAllergyState(item))]);
      setForm(replaces ? { kind: form.kind, label: created.label, details: created.details } : { ...form, label: "", details: "" });
      setMessage("");
      void outcome.success(replaces
        ? { title: "Enregistré", message: "Votre information est enregistrée et votre carte d’urgence est à jour." }
        : { title: "Déclaration ajoutée", message: "Elle est dans votre carnet et reste marquée « déclarée par vous ».", note: "Un médecin pourra la confirmer lors d’une consultation." });
    } catch (error) {
      void outcome.failure(error, { title: "Déclaration non enregistrée", fallback: "L’enregistrement a échoué. Votre saisie est conservée à l’écran : réessayez dans un instant." });
    } finally { setBusy(false); }
  }

  const unique = SINGLETON.includes(form.kind);
  const allergyChoice = form.kind === "allergy";
  const typedAllergy = !allergyChoice || allergyMode === "listed";
  const freeText = (form.kind === "allergy" || form.kind === "antecedent" || form.kind === "treatment") && typedAllergy;
  const physicalKind = form.kind === "height" || form.kind === "weight";
  const formCard = (
        <form className="card" onSubmit={submit} ref={formRef} id="ajouter">
          <span className="eyebrow">{unique && current(form.kind) ? "Modifier" : "Ajouter"}</span>
          <h2>{unique ? KINDS[form.kind] : "Une déclaration"}</h2>
          <label className="field"><span>Type</span><select value={form.kind} onChange={(event) => chooseKind(event.target.value as Kind)}>{(Object.entries(KINDS) as [Kind, string][]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {form.kind === "blood_group" && <label className="field"><span>Groupe sanguin déclaré</span><select required value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })}><option value="">Choisir un groupe</option>{BLOOD_GROUPS.map((group) => <option key={group} value={group}>{group}</option>)}</select></label>}
          {form.kind === "city" && <label className="field"><span>Ville</span><input required maxLength={120} autoComplete="address-level2" value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="Ex. Abidjan" /></label>}
          {form.kind === "emergency_contact" && <>
            <label className="field"><span>Nom du contact d’urgence</span><input required maxLength={120} autoComplete="off" value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="Ex. Awa Koné (sœur)" /></label>
            <label className="field"><span>Téléphone du contact</span><input required type="tel" inputMode="tel" maxLength={32} autoComplete="off" value={form.details} onChange={(event) => setForm({ ...form, details: event.target.value })} placeholder="+225 07 00 00 00 00" /></label>
          </>}
          {allergyChoice && (
            <fieldset className="allergy-choice">
              <legend>Votre situation</legend>
              {([["listed", "J’ai une allergie à déclarer"], ["none", "Aucune allergie connue"], ["unknown", "Je ne sais pas"]] as [AllergyMode, string][]).map(([value, text]) => (
                <label key={value}><input type="radio" name="allergy-mode" value={value} checked={allergyMode === value} onChange={() => { setAllergyMode(value); setMessage(""); }} /><span>{text}</span></label>
              ))}
            </fieldset>
          )}
          {freeText && <label className="field"><span>Nom ou libellé</span><input required maxLength={160} value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="Ex. pénicilline, arachide" /></label>}
          {physicalKind && <label className="field"><span>{form.kind === "height" ? "Taille (cm)" : "Poids (kg)"}</span><input required type="number" inputMode="decimal" min={form.kind === "height" ? "30" : "1"} max={form.kind === "height" ? "250" : "500"} step="0.1" value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder={form.kind === "height" ? "Ex. 170" : "Ex. 65"} /></label>}
          {(freeText || form.kind === "blood_group") && <label className="field"><span>Détails (facultatif)</span><textarea maxLength={500} value={form.details} onChange={(event) => setForm({ ...form, details: event.target.value })} /></label>}
          <button className="button primary" type="submit" disabled={busy}>{busy ? "Enregistrement…" : unique ? "Enregistrer" : "Ajouter à mon carnet"}</button>
          <p className="status" role="status" aria-live="polite">{message}</p>
        </form>
  );
  const fieldsCard = (
      <section id="carte-urgence" className="card carnet-card-fields" aria-labelledby="card-fields-title">
        <div className="section-heading"><div><h2 id="card-fields-title">Ce que la carte affiche</h2></div></div>
        <p className="muted">Ces informations alimentent votre carte d’urgence. Modifiez-les ici : la carte et son QR se mettent à jour tout seuls.</p>
        <ul className="carnet-card-fields__list">
          {CARD_FIELDS.map((field) => {
            const value = current(field.kind);
            return <li key={field.kind}>
              <span className="carnet-card-fields__name">{field.label}</span>
              <span className={value ? "carnet-card-fields__value" : "carnet-card-fields__value is-empty"} translate="no">{value ? (field.kind === "emergency_contact" ? `${value.label} · ${value.details}` : value.label) : "À renseigner"}</span>
              <button type="button" className="button small" onClick={() => { chooseKind(field.kind); formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>{value ? "Modifier" : "Renseigner"}</button>
            </li>;
          })}
        </ul>
      </section>
  );
  const listCard = (
        <section className="card" aria-label="Mes déclarations">
          <div className="section-heading"><div><span className="eyebrow">Provenance visible</span><h2>Mes déclarations</h2></div><span className="count-badge">{items?.length ?? "…"}</span></div>
          {items === null ? <div className="skeleton" role="status"><span className="sr-only">Chargement…</span><i /></div> : items.length === 0 ? <p className="empty">Aucune déclaration pour le moment. Vous gardez la main sur ce que vous ajoutez.</p> : (
            <div className="stack">
              {items.map((item) => (
                <article className="record declaration" key={item.id}>
                  <div className="declaration__body">
                    <span className="declaration__kind">{({ ...KINDS, surgery: "Intervention chirurgicale", implant: "Implant ou dispositif médical", other_medical: "Autre information médicale" } as Record<string, string>)[item.kind] ?? "Antécédent"}</span>
                    <strong className="declaration__label" translate="no">{item.label}</strong>
                    {item.details && (item.kind === "emergency_contact" ? <p className="declaration__details" translate="no"><a href={`tel:${item.details.replace(/[^+\d]/g, "")}`}>{item.details}</a></p> : <p className="muted declaration__details">{item.details}</p>)}
                  </div>
                  {/* La provenance passe sous le texte et garde toujours sa forme, quelle que soit la longueur de la déclaration. */}
                  <span className="badge declared">{item.provenance.label}</span>
                </article>
              ))}
            </div>
          )}
        </section>
  );

  // Page d'accueil de l'onglet : des tuiles qui ouvrent chacune SA page (plus aucun bloc qui se plie ou se déplie).
  if (!section) {
    return (
      <div className="stack-lg">
        <PageHeader title="Ce que je déclare" lead="Ce que vous déclarez reste « déclaré » tant qu’un médecin ne l’a pas confirmé." />
        <div className="section-grid">
          {CARNET_SECTIONS.filter((entry) => !entry.feature || pilotOpen(entry.feature)).map((entry) => <TileLink key={entry.slug} href={`/patient/carnet/${entry.slug}`} title={entry.title} icon={entry.icon} hint={entry.hint} />)}
        </div>
      </div>
    );
  }

  const entry = CARNET_SECTIONS.find((candidate) => candidate.slug === section);
  const closed = Boolean(entry?.feature && !pilotOpen(entry.feature));
  return (
    <div className="stack-lg">
      <Link className="carnet-back" href="/patient/carnet"><span aria-hidden="true">←</span> Ce que je déclare</Link>
      <PageHeader title={entry?.title ?? "Ce que je déclare"} />
      {closed && <p className="notice" role="status">Cette rubrique n’est pas encore ouverte pour votre compte.</p>}
      {!closed && section === "carte" && <>
        {fieldsCard}
        {formCard}
      </>}
      {!closed && section === "declarations" && <>
        <PatientAttestations />
        <div className="patient-grid">
          {formCard}
          {listCard}
        </div>
        {pilotOpen("measurements") && <HealthMeasurements />}
      </>}
      {!closed && section === "documents" && <MedicalDocuments />}
      {!closed && section === "vaccins" && <Vaccinations />}
      {!closed && section === "rappels" && <MedicationReminders />}
      {!closed && section === "suivi" && <FollowUpPlans />}
      {!closed && section === "rendez-vous" && <PatientAppointments />}
      {!closed && section === "export" && <PatientCarnetExport />}
    </div>
  );
}
