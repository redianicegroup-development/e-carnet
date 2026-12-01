"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../infrastructure/api/client";
import { useConfirm } from "./modal/ConfirmProvider";
import { useOutcome } from "./modal/OutcomeProvider";
import { ConsultationSeal } from "./ConsultationSeal";
import { getPendingForGrant, waitForResults, type PendingForGrant } from "../application/lab-results";
import { PendingResultsPanel, ProfessionalPendingList } from "./ProfessionalPendingResults";
import { SYMPTOM_PICTOGRAMS } from "../lib/pictograms";
import { ProfessionalMeasurementEntry } from "./ProfessionalMeasurementEntry";
import { ProfessionalTemplateApprovals } from "./ProfessionalTemplateApprovals";
import { ProfessionalGuestAccess } from "./ProfessionalGuestAccess";
import { ProfessionalGuestToConfirm } from "./ProfessionalGuestToConfirm";
import { listGuestConsultationsToConfirm, rejectGuestConsultation, type GuestConsultationToConfirm } from "../application/guest-access";
import { CollapsibleSection } from "./ui/CollapsibleSection";
import { PersonAvatar } from "./ui/PersonAvatar";
import { Icon } from "./ui/Icon";
import { InfoTip } from "./ui/InfoTip";
import { ProfessionalGiveAppointment } from "./ProfessionalGiveAppointment";
import { usePilotOpen } from "./shell/usePilot";
import { EstablishmentLogo } from "./EstablishmentLogo";
import { useProfessionalProfile } from "./ClinicalGate";
import { ChipPicker, FormSection, VitalsPicker } from "./consultation/ConsultationParts";
import { ExamPicker, PrescriptionPicker, type ExamDraft, type LineDraft } from "./consultation/OrderPickers";
import { Encounter, listAuthorizedEncounters, listProfessionalGrants, ProfessionalGrant, uploadExamProof, validateProfessionalConsultation, type ConsultationInput } from "../application/professional-access-grants";
import { CARE_PLAN_ITEMS, CLINICAL_FINDINGS, CONCLUSION_ITEMS, DIAGNOSES, buildPicked } from "../lib/consultation-options";
import { buildObservations, OBSERVATIONS_MAX, OTHER_MAX, parseObservations, SYMPTOMS, type SymptomsForm } from "../lib/preconsult";
import { emptyVitalsForm, parseVitalsForm, vitalsToForm, type VitalsForm } from "../lib/vitals";
import "./consultation-flow.css";
import { ProfessionalAttestationReminder } from "./ProfessionalAttestations";
import "./consultation/consultation-card.css";

/* Consultation du médecin. Même expérience que la pré-consultation du patient : on SÉLECTIONNE (puces, listes), on n'écrit que l'« Autre ».
   Le patient est choisi parmi ses autorisations actives DANS L'ÉTABLISSEMENT ACTIF, qui se règle depuis « Mon rattachement ». */

type PickState = { selected: string[]; other: string };
const EMPTY_PICK: PickState = { selected: [], other: "" };

type OrdersResult = { ok: true; prescription_lines: NonNullable<ConsultationInput["prescription_lines"]>; exams: ExamDraft[] } | { ok: false; message: string };

/** Lignes d'ordonnance et examens → charge utile. Une ligne entièrement vide est ignorée ; une ligne à moitié remplie est refusée. */
function checkOrders(lines: LineDraft[], exams: ExamDraft[]): OrdersResult {
  const prescription_lines: NonNullable<ConsultationInput["prescription_lines"]> = [];
  for (const line of lines) {
    const draft = { drug_name: line.drug_name.trim(), dosage: line.dosage.trim(), posology: line.posology.trim(), duration: line.duration.trim(), instructions: line.instructions.trim() };
    if (!Object.values(draft).some(Boolean)) continue;
    if (!draft.drug_name) return { ok: false, message: "Ordonnance : choisissez le médicament pour chaque ligne." };
    if (!draft.posology) return { ok: false, message: `Ordonnance : choisissez la posologie de ${draft.drug_name}.` };
    prescription_lines.push(draft);
  }
  // Un examen sans libellé ni photo est ignoré ; avec une photo seule, la demande reste valable (la photo est la preuve).
  return { ok: true, prescription_lines, exams: exams.filter((exam) => exam.label.trim() || exam.photo) };
}

/* Page « Suivi » du professionnel : compléter la pré-consultation, signer, mode invité.
   Décision du 25/11/2026 : plus d'historique « Mes consultations » ici (le professionnel n'a pas à relire ses consultations signées après coup)
   et plus de tuiles « Plans de suivi » ni « Vaccinations à confirmer » (les vaccins sont saisis par les agents de vaccination). */
/* `tiles` : tuiles de suivi posées par la page à côté du mode invité (plans de suivi, vaccinations à confirmer). */
export function ProfessionalConsultations({ tiles }: { tiles?: ReactNode } = {}) {
  // Pilotes : RDV (pilote 2), mesures (pilote 2), attente des résultats et mode invité (pilote 3) n'apparaissent que si le niveau les ouvre.
  const pilotOpen = usePilotOpen();
  const confirm = useConfirm();
  const outcome = useOutcome();
  const profile = useProfessionalProfile();
  const [grants, setGrants] = useState<ProfessionalGrant[]>([]);
  const [encounters, setEncounters] = useState<Encounter[]>([]);
  const [grantId, setGrantId] = useState("");
  const [encounterId, setEncounterId] = useState("");
  const [reason, setReason] = useState("");
  const [symptoms, setSymptoms] = useState<SymptomsForm>({ selected: [], other: "" });
  const [vitalsForm, setVitalsForm] = useState<VitalsForm>(emptyVitalsForm());
  const [clinical, setClinical] = useState<PickState>(EMPTY_PICK);
  const [diagnosis, setDiagnosis] = useState<PickState>(EMPTY_PICK);
  const [carePlan, setCarePlan] = useState<PickState>(EMPTY_PICK);
  const [conclusion, setConclusion] = useState<PickState>(EMPTY_PICK);
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [exams, setExams] = useState<ExamDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingEncounters, setLoadingEncounters] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Signature ou cachet enregistrés : sans eux, le serveur refuse la validation. La barrière s'affiche sous le formulaire.
  const [sealReady, setSealReady] = useState(false);
  const [message, setMessage] = useState("Chargement des autorisations actives…");
  // Photos déjà envoyées : si la signature échoue après l'envoi, un nouvel essai réutilise la photo au lieu de la renvoyer.
  const uploadedProofs = useRef(new WeakMap<File, string>());
  // PRO-21 : consultation de CE patient qui attendait des résultats (null : parcours habituel, ou fonction éteinte).
  const [pending, setPending] = useState<PendingForGrant | null>(null);
  // Mode invité (médecin sans téléphone) : consultations écrites en son nom sur le téléphone d'un patient, à relire puis signer.
  const [guestItems, setGuestItems] = useState<GuestConsultationToConfirm[]>([]);
  const [guestPending, setGuestPending] = useState<GuestConsultationToConfirm | null>(null);
  // Bouton « RDV » : fenêtre pour donner un rendez-vous au patient de la consultation, et sa confirmation à côté du bouton.
  const [rdvOpen, setRdvOpen] = useState(false);
  const [rdvNotice, setRdvNotice] = useState("");

  const activeMembership = profile.status === "ready" ? profile.profile.memberships.find((item) => item.establishment_id === profile.profile.active_establishment && item.status === "active") ?? null : null;

  useEffect(() => {
    let active = true;
    listProfessionalGrants().then((allGrants) => {
      if (!active) return;
      const usable = allGrants.filter((grant) => grant.status === "active" && grant.scope.includes("preconsultation"));
      setGrants(usable);
      setMessage(usable.length === 1 ? "Un patient a autorisé son accès." : "Données chargées.");
      // Venu du scan du QR : le patient qui vient de se connecter s'ouvre tout de suite, même s'il y en a d'autres. Le paramètre est retiré de l'adresse.
      const scanned = new URLSearchParams(window.location.search).get("acces");
      if (scanned) window.history.replaceState(null, "", window.location.pathname);
      const target = scanned ? usable.find((grant) => grant.id === scanned) : undefined;
      // Sinon, un seul patient autorisé : inutile de le choisir, sa pré-consultation s'ouvre directement.
      if (target) void chooseGrant(target.id, { reveal: true });
      else if (usable.length === 1) void chooseGrant(usable[0].id);
    }).catch((error: unknown) => {
      if (active) setMessage(error instanceof ApiError ? error.message : "Impossible de charger les consultations.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    listGuestConsultationsToConfirm().then((items) => { if (active) setGuestItems(items); }).catch(() => { /* fonction éteinte ou indisponible : rien à confirmer */ });
    return () => { active = false; };
  }, []);

  function resetForm() {
    setRdvOpen(false); setRdvNotice("");
    setReason(""); setSymptoms({ selected: [], other: "" }); setVitalsForm(emptyVitalsForm());
    setClinical(EMPTY_PICK); setDiagnosis(EMPTY_PICK); setCarePlan(EMPTY_PICK); setConclusion(EMPTY_PICK);
    setLines([]); setExams([]);
  }

  async function chooseGrant(value: string, options: { reveal?: boolean } = {}) {
    setRdvOpen(false); setRdvNotice("");
    setGuestPending(null);
    setGrantId(value);
    setEncounterId("");
    setEncounters([]);
    setPending(null);
    if (!value) return;
    setLoadingEncounters(true);
    try {
      const drafts = await listAuthorizedEncounters(value);
      setEncounters(drafts);
      setEncounterId(drafts[0]?.id ?? "");
      // Le brouillon du patient (ou de l'infirmier) préremplit la consultation : on relit, corrige et complète au lieu de ressaisir.
      setReason(drafts[0]?.reason ?? "");
      setSymptoms(parseObservations(drafts[0]?.observations));
      setVitalsForm(vitalsToForm(drafts[0]?.vitals));
      setMessage(drafts.length ? "Pré-consultation du patient chargée." : "Le patient n’a pas encore préparé de pré-consultation.");
      await loadPending(value, { prefill: true });
      // Le dossier du patient scanné est amené sous les yeux du professionnel (début du formulaire de consultation).
      if (options.reveal) window.requestAnimationFrame(() => document.getElementById("terminer-consultation")?.scrollIntoView({ block: "start", behavior: "smooth" }));
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "Pré-consultations indisponibles.");
    } finally {
      setLoadingEncounters(false);
    }
  }

  /* Mode invité : l'accès vient de s'ouvrir sur confirmation du profil, la pré-consultation est créée. Le patient rejoint la liste des
     autorisations actives et son formulaire de consultation s'ouvre, comme après un scan de QR. */
  async function openGuestGrant(grant: ProfessionalGrant) {
    setGrants((current) => [grant, ...current.filter((item) => item.id !== grant.id)]);
    await chooseGrant(grant.id, { reveal: true });
  }

  /* Mode invité, médecin sans téléphone : le formulaire habituel s'ouvre prérempli avec ce qui a été écrit sur le téléphone du patient. Le médecin
     relit, corrige, complète, puis signe : c'est la signature ordinaire qui crée la consultation. L'accès de 2 h est fermé depuis longtemps : la
     confirmation repose sur cette saisie en attente, pas sur un accès actif (ni photo d'examen ni mesure à ce stade). */
  function reviewGuest(item: GuestConsultationToConfirm) {
    const draft = item.draft;
    setGuestPending(item);
    setPending(null);
    setGrantId(item.access_grant_id);
    setEncounters([item.encounter]);
    setEncounterId(item.source_encounter_id);
    setReason(draft.reason ?? item.encounter.reason ?? "");
    setSymptoms(parseObservations(draft.symptoms ?? item.encounter.observations));
    setVitalsForm(vitalsToForm((draft.vitals ?? item.encounter.vitals) as Parameters<typeof vitalsToForm>[0]));
    setClinical({ selected: [], other: draft.clinical_exam ?? "" });
    setDiagnosis({ selected: [], other: draft.diagnosis ?? "" });
    setCarePlan({ selected: [], other: draft.care_plan ?? "" });
    setConclusion({ selected: [], other: draft.conclusion ?? "" });
    setLines((draft.prescription_lines ?? []) as LineDraft[]);
    setExams([]);
    setMessage(`Consultation écrite sur le téléphone de ${item.patient_name || "ce patient"} : relisez, corrigez si besoin, puis signez.`);
    window.requestAnimationFrame(() => document.getElementById("terminer-consultation")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }

  function leaveGuestReview() {
    resetForm();
    setGuestPending(null);
    setGrantId("");
    setEncounters([]);
    setEncounterId("");
    setMessage("Relecture quittée : la consultation reste à confirmer.");
    if (grants.length === 1) void chooseGrant(grants[0].id);
  }

  async function rejectGuest(item: GuestConsultationToConfirm) {
    const accepted = await confirm({
      title: "Rejeter cette consultation ?",
      message: "Elle ne sera pas signée et n’entrera pas dans le carnet du patient. Le patient en sera informé.",
      note: "Utilisez-le si vous ne reconnaissez pas cette saisie.",
      confirmLabel: "Rejeter",
      cancelLabel: "La garder",
    });
    if (!accepted) return;
    try {
      await rejectGuestConsultation(item.id);
      setGuestItems((current) => current.filter((entry) => entry.id !== item.id));
      if (guestPending?.id === item.id) leaveGuestReview();
      setMessage("");
      void outcome.success({ title: "Consultation rejetée", message: "Elle n’entre pas dans le carnet du patient. Le patient en a été informé." });
    } catch (error) {
      void outcome.failure(error, { title: "Consultation non rejetée", fallback: "Le rejet a échoué : la consultation reste à traiter. Réessayez dans un instant." });
    }
  }

  /* Reprise : le brouillon enregistré à « Attendre les résultats » remplace la pré-consultation du patient ; les examens, eux, viennent de
     l'attente (le serveur ignore ceux que le client enverrait). Sans attente, ou fonction éteinte (404), rien ne change. */
  async function loadPending(forGrant: string, options: { prefill: boolean }) {
    try {
      const found = await getPendingForGrant(forGrant);
      setPending(found);
      if (!found || !options.prefill) return;
      const draft = found.draft;
      setEncounterId((current) => found.source_encounter_id || current);
      setReason(draft.reason ?? "");
      setSymptoms(parseObservations(draft.symptoms));
      if (draft.vitals) setVitalsForm(vitalsToForm(draft.vitals as Parameters<typeof vitalsToForm>[0]));
      setClinical({ selected: [], other: draft.clinical_exam ?? "" });
      setDiagnosis({ selected: [], other: draft.diagnosis ?? "" });
      setCarePlan({ selected: [], other: draft.care_plan ?? "" });
      setConclusion({ selected: [], other: draft.conclusion ?? "" });
      setLines((draft.prescription_lines ?? []) as LineDraft[]);
      setExams([]);
      setMessage(found.status === "waiting_results" ? "Cette consultation attend encore des résultats." : "Résultats reçus : relisez, complétez et signez.");
    } catch {
      setPending(null);
    }
  }

  /* Photos de demande d'examen envoyées avant l'enregistrement ; un nouvel essai réutilise la photo déjà envoyée. */
  async function buildRequestedExams(list: ExamDraft[]) {
    const requested_exams: NonNullable<ConsultationInput["requested_exams"]> = [];
    for (const exam of list) {
      let proof: string | null = null;
      if (exam.photo) {
        proof = uploadedProofs.current.get(exam.photo) ?? null;
        if (!proof) { proof = (await uploadExamProof(grantId, exam.photo)).id; uploadedProofs.current.set(exam.photo, proof); }
      }
      requested_exams.push({ kind: exam.kind, label: exam.label.trim(), ...(proof ? { proof_document_id: proof } : {}) });
    }
    return requested_exams;
  }

  async function waitResults() {
    if (!grantId || !encounterId) return;
    const parsedVitals = parseVitalsForm(vitalsForm);
    if (!parsedVitals.ok) { setMessage(parsedVitals.message); return; }
    const orders = checkOrders(lines, exams);
    if (!orders.ok) { setMessage(orders.message); return; }
    if (orders.exams.length === 0) { setMessage("Ajoutez au moins un examen à la section « Examens demandés » avant d’attendre les résultats."); return; }
    const accepted = await confirm({
      title: "Attendre les résultats ?",
      message: "Votre saisie est enregistrée sans être signée. Votre accès au carnet du patient se ferme, et la consultation reste bloquée tant que les résultats ne sont pas arrivés.",
      note: "Le patient montrera son QR d’examen au laboratoire. Pour reprendre, il présentera un nouveau QR d’accès.",
      confirmLabel: "Attendre les résultats",
      cancelLabel: "Continuer à rédiger",
    });
    if (!accepted) return;
    setSubmitting(true);
    try {
      const requested_exams = await buildRequestedExams(orders.exams);
      await waitForResults({
        access_grant_id: grantId,
        source_encounter_id: encounterId,
        reason: reason.trim(),
        symptoms: buildObservations(symptoms),
        clinical_exam: buildPicked(clinical.selected, CLINICAL_FINDINGS, clinical.other),
        diagnosis: buildPicked(diagnosis.selected, DIAGNOSES, diagnosis.other),
        vitals: parsedVitals.vitals,
        prescription_lines: orders.prescription_lines,
        requested_exams,
        conclusion: buildPicked(conclusion.selected, CONCLUSION_ITEMS, conclusion.other),
        care_plan: buildPicked(carePlan.selected, CARE_PLAN_ITEMS, carePlan.other),
      });
      // L'accès s'est fermé côté serveur : ce patient quitte la liste des patients connectés.
      const waitingGrantId = grantId;
      setGrants((current) => current.filter((grant) => grant.id !== waitingGrantId));
      resetForm();
      setEncounters([]);
      setEncounterId("");
      setGrantId("");
      setPending(null);
      setMessage("");
      void outcome.success({ title: "Consultation mise en attente", message: "Votre accès s’est fermé. La consultation se rouvrira quand le patient présentera un nouveau QR, une fois les résultats reçus." });
    } catch (error) {
      void outcome.failure(error, { title: "Mise en attente impossible", fallback: "La consultation n’a pas été mise en attente : votre saisie est conservée. Réessayez dans un instant." });
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!grantId || !encounterId) return;
    if (pending?.status === "waiting_results") { setMessage("Cette consultation attend encore des résultats : attendez-les, ou abandonnez l’examen manquant."); return; }
    if (!sealReady) { setMessage("Ajoutez votre signature ou votre cachet avant de signer la consultation."); return; }
    const diagnosisText = buildPicked(diagnosis.selected, DIAGNOSES, diagnosis.other);
    const conclusionText = buildPicked(conclusion.selected, CONCLUSION_ITEMS, conclusion.other);
    if (!conclusionText && !diagnosisText) { setMessage("Choisissez au moins le diagnostic ou la conclusion avant de signer."); return; }
    const parsedVitals = parseVitalsForm(vitalsForm);
    if (!parsedVitals.ok) { setMessage(parsedVitals.message); return; }
    const orders = checkOrders(lines, exams);
    if (!orders.ok) { setMessage(orders.message); return; }
    if (guestPending && orders.exams.some((exam) => exam.photo)) { setMessage("Pour une consultation écrite sur le téléphone du patient, choisissez l’examen dans la liste : la photo de la demande n’est pas disponible."); return; }
    const accepted = await confirm({
      title: "Terminer et signer la consultation ?",
      message: "La signature clôture la pré-consultation du patient et la rattache à votre établissement. L’ordonnance et les examens demandés sont signés avec la consultation.",
      note: guestPending ? "Cette action ne peut pas être annulée : la consultation, écrite sur le téléphone du patient, entrera dans son carnet avec votre signature." : "Cette action ne peut pas être annulée : le patient verra la consultation dans son carnet, et votre accès à son carnet se fermera automatiquement.",
      confirmLabel: "Signer et clôturer",
      cancelLabel: "Continuer à rédiger",
    });
    if (!accepted) return;
    setSubmitting(true);
    try {
      const requested_exams = pending ? [] : await buildRequestedExams(orders.exams);
      await validateProfessionalConsultation({
        access_grant_id: grantId,
        source_encounter_id: encounterId,
        ...(pending ? { pending_consultation_id: pending.id } : {}),
        ...(guestPending ? { guest_consultation_id: guestPending.id } : {}),
        reason: reason.trim(),
        symptoms: buildObservations(symptoms),
        clinical_exam: buildPicked(clinical.selected, CLINICAL_FINDINGS, clinical.other),
        diagnosis: diagnosisText,
        vitals: parsedVitals.vitals,
        prescription_lines: orders.prescription_lines,
        requested_exams,
        conclusion: conclusionText,
        care_plan: buildPicked(carePlan.selected, CARE_PLAN_ITEMS, carePlan.other),
        attestation_svg: "<svg></svg>",
      });
      if (guestPending) { const signedGuestId = guestPending.id; setGuestItems((current) => current.filter((entry) => entry.id !== signedGuestId)); setGuestPending(null); }
      // L'accès s'est fermé de lui-même à la signature (côté serveur) : ce patient quitte la liste des patients connectés.
      const signedGrantId = grantId;
      setGrants((current) => current.filter((grant) => grant.id !== signedGrantId));
      resetForm();
      setEncounters([]);
      setEncounterId("");
      setGrantId("");
      setPending(null);
      setMessage("");
      void outcome.success({
        title: "Consultation signée",
        message: guestPending ? "La consultation est confirmée et signée. Elle est dans le carnet du patient, avec la date à laquelle elle a été rédigée." : "La consultation est signée et le carnet du patient est à jour.",
        note: guestPending ? undefined : "La pré-consultation est clôturée et votre accès s’est fermé automatiquement.",
      });
    } catch (error) {
      void outcome.failure(error, { title: "Consultation non signée", fallback: "La signature a échoué : rien n’a été enregistré et votre saisie est conservée. Vérifiez votre signature ou votre cachet puis réessayez.", note: "Votre accès au carnet du patient reste ouvert." });
    } finally {
      setSubmitting(false);
    }
  }

  // Pendant la relecture d'une consultation écrite en mode invité, seul ce patient est proposé : son accès de 2 h est fermé depuis longtemps.
  const shownGrants: ProfessionalGrant[] = guestPending ? [{
    id: guestPending.access_grant_id, reference: "invité", professional_id: null, establishment_id: null, professional_name: "", facility_label: guestPending.facility_label,
    scope: ["preconsultation"], source_establishments: [], access_mode: "guest_pro", status: "active", starts_at: null, expires_at: null, extension_count: 0,
    patient_name: guestPending.patient_name, patient_avatar: guestPending.patient_avatar,
  }] : grants;
  // Pas de saisie de mesure pendant la relecture : l'accès de 2 h est fermé, le serveur la refuserait.
  const selectedGrant = guestPending ? null : shownGrants.find((grant) => grant.id === grantId) ?? null;
  const symptomsTooLong = buildObservations(symptoms).length > OBSERVATIONS_MAX;

  return <div className="stack-lg"><ProfessionalTemplateApprovals /><ProfessionalPendingList /><ProfessionalAttestationReminder grantId={grantId} /><ProfessionalGuestToConfirm items={guestItems} activeId={guestPending?.id ?? null} onReview={reviewGuest} onReject={(item) => void rejectGuest(item)} /><section className="hero-page"><div className="page-header__title"><h1>Compléter sans ressaisir.</h1><InfoTip label="Plus d’informations : consultation">La dernière pré-consultation du patient s’affiche dès que son autorisation est active. En signant, vous la clôturez.</InfoTip></div><p className="notice" role="status" aria-live="polite">{message}</p></section><section className="patient-grid"><form id="terminer-consultation" className="card preconsult-form" onSubmit={submit}><h2>Terminer la consultation</h2>{loading ? <p className="empty">Chargement des autorisations…</p> : shownGrants.length === 0 ? <p className="empty">Aucune autorisation active permettant de reprendre une pré-consultation.</p> : <>
    <div className="consult-context">
      {activeMembership && <div className="consult-establishment"><EstablishmentLogo logo={activeMembership.establishment_logo} name={activeMembership.establishment_name} size={40} /><div><span className="muted">Établissement actif</span><strong>{activeMembership.establishment_name}</strong></div><Link className="button small" href="/professionnel/acces">Changer</Link></div>}
      {shownGrants.length > 1 && <div className="patient-picker" role="group" aria-label="Patient"><span className="eyebrow">Patient</span>{shownGrants.map((grant) => <button type="button" key={grant.id} className="patient-option" aria-pressed={grant.id === grantId} onClick={() => void chooseGrant(grant.id)}><PersonAvatar src={grant.patient_avatar} name={grant.patient_name || grant.reference} size={40} /><span><strong>{grant.patient_name || `Accès ${grant.reference}`}</strong><small className="muted">{grant.access_mode === "guest" ? "Mode invité · " : ""}Accès {grant.reference}</small></span></button>)}</div>}
    {guestPending && <div className="notice guest-review" role="status"><span>Relecture d’une consultation écrite sur le téléphone du patient.</span><button type="button" className="button small" onClick={leaveGuestReview}>Quitter la relecture</button></div>}
      {shownGrants.length === 1 && <div className="patient-picker"><span className="eyebrow">Patient</span><div className="patient-option" aria-current="true"><PersonAvatar src={shownGrants[0].patient_avatar} name={shownGrants[0].patient_name || shownGrants[0].reference} size={40} /><span><strong>{shownGrants[0].patient_name || `Accès ${shownGrants[0].reference}`}</strong><small className="muted">{shownGrants[0].access_mode === "guest_pro" ? "Mode invité · à confirmer" : `${shownGrants[0].access_mode === "guest" ? "Mode invité · " : ""}Accès ${shownGrants[0].reference}`}</small></span></div></div>}
    </div>
    {!grantId ? <p className="muted">Choisissez le patient pour lire sa dernière pré-consultation.</p> : <>
    <div className="preconsult-read" aria-live="polite"><span className="preconsult-read__label">Pré-consultation du patient</span>{loadingEncounters ? <p className="muted">Chargement…</p> : !grantId ? <p className="muted">Choisissez une autorisation pour lire la dernière pré-consultation.</p> : encounters.length === 0 ? <p className="empty">Aucune pré-consultation en préparation pour ce patient.</p> : encounters.map((encounter) => <article className="record preconsult-read__item" key={encounter.id}><div><strong>{encounter.reason || "Sans motif"}</strong>{encounter.observations && <p>{encounter.observations}</p>}{Object.keys(encounter.template_responses ?? {}).length > 0 && <dl className="kv">{Object.entries(encounter.template_responses ?? {}).map(([key, value]) => { const field = encounter.template_fields?.find((entry) => entry.key === key); return <div key={key}><dt>{field?.label ?? key}</dt><dd>{typeof value === "boolean" ? (value ? "Oui" : "Non") : String(value)}{field?.unit ? ` ${field.unit}` : ""}</dd></div>; })}</dl>}{encounter.recorded_with_help && <p className="muted">Rempli avec l’aide de : {encounter.recorded_with_help}</p>}</div><span className="badge pending">Brouillon</span></article>)}</div>
    {pending && <PendingResultsPanel grantId={grantId} pending={pending} onChanged={() => void loadPending(grantId, { prefill: false })} />}
    <FormSection num={1} title="Quel est le motif de la consultation ?"><label className="field"><span>Motif</span><input maxLength={240} value={reason} onChange={(event) => setReason(event.target.value)} /></label></FormSection>
    <FormSection num={2} title="Quels symptômes ou maux le patient ressent-il ?" hint="Cochez ce qui correspond (facultatif).">
      <ChipPicker label="Symptômes les plus fréquents" options={SYMPTOMS} pictograms={SYMPTOM_PICTOGRAMS} selected={symptoms.selected} other={symptoms.other} onSelected={(selected) => setSymptoms({ ...symptoms, selected })} onOther={(other) => setSymptoms({ ...symptoms, other })} otherLabel="Autre symptôme, depuis quand, intensité (facultatif)" otherPlaceholder="Si le symptôme n’est pas dans la liste, écrivez-le ici." maxOther={OTHER_MAX} rows={3} />
      {symptomsTooLong && <p className="status" role="alert">Le texte est trop long : raccourcissez-le.</p>}
    </FormSection>
    <FormSection num={3} title="Quelles constantes ont été relevées ?" hint="Relevées en pré-consultation : relisez, corrigez ou complétez. Tension et glycémie restent telles qu’écrites, sans conversion ni unité supposée."><VitalsPicker value={vitalsForm} onChange={setVitalsForm} /></FormSection>
    <FormSection num={4} title="Examen clinique" hint="Cochez les constats de votre examen (facultatif)."><ChipPicker label="Constats de l’examen clinique" options={CLINICAL_FINDINGS} selected={clinical.selected} other={clinical.other} onSelected={(selected) => setClinical({ ...clinical, selected })} onOther={(other) => setClinical({ ...clinical, other })} otherLabel="Autre constat (facultatif)" /></FormSection>
    <FormSection num={5} title="Diagnostic" hint="Diagnostic ou conclusion : l’un des deux est nécessaire pour signer."><ChipPicker label="Diagnostics les plus fréquents" options={DIAGNOSES} selected={diagnosis.selected} other={diagnosis.other} onSelected={(selected) => setDiagnosis({ ...diagnosis, selected })} onOther={(other) => setDiagnosis({ ...diagnosis, other })} otherLabel="Autre diagnostic (facultatif)" /></FormSection>
    <FormSection num={6} title="Conduite à tenir"><ChipPicker label="Conduite à tenir" options={CARE_PLAN_ITEMS} selected={carePlan.selected} other={carePlan.other} onSelected={(selected) => setCarePlan({ ...carePlan, selected })} onOther={(other) => setCarePlan({ ...carePlan, other })} otherLabel="Autre consigne (facultatif)" /></FormSection>
    <FormSection num={7} title="Conclusion"><ChipPicker label="Conclusion" options={CONCLUSION_ITEMS} selected={conclusion.selected} other={conclusion.other} onSelected={(selected) => setConclusion({ ...conclusion, selected })} onOther={(other) => setConclusion({ ...conclusion, other })} otherLabel="Autre conclusion (facultatif)" /></FormSection>
    <FormSection num={8} title="Ordonnance" hint="Choisissez dans les listes ; « Autre » pour ce qui n’y figure pas."><PrescriptionPicker lines={lines} onChange={setLines} /></FormSection>
    {!pending && <FormSection num={9} title="Examens demandés" hint="Choisissez l’examen, ou joignez la photo de la demande si vous préférez ne pas le saisir. Si le résultat est nécessaire pour conclure, utilisez « Attendre les résultats »."><ExamPicker exams={exams} onChange={setExams} /></FormSection>}
    <p className="muted">Cette validation ne constitue pas une signature électronique qualifiée.</p><ConsultationSeal onReadyChange={setSealReady} />{selectedGrant && pilotOpen("appointments") && <div className="consult-rdv"><button className="button" type="button" onClick={() => setRdvOpen(true)}><Icon name="clock" size={18} />RDV</button>{rdvNotice && <p className="notice" role="status">{rdvNotice}</p>}</div>}{!pending && !guestPending && pilotOpen("laboratory") && <button className="button" type="button" disabled={submitting || !encounterId || exams.length === 0} onClick={() => void waitResults()}>Attendre les résultats</button>} {pending?.status !== "waiting_results" && <><button className="button primary" type="submit" disabled={submitting || !encounterId || !sealReady} aria-disabled={submitting || !encounterId || !sealReady}>{submitting ? "Signature…" : "Terminer et signer"}</button>{!sealReady && encounterId && <p className="muted" role="status">« Terminer et signer » s’active dès que votre signature ou votre cachet est enregistré.</p>}</>}</>}</>}</form>{selectedGrant && pilotOpen("measurements") && <ProfessionalMeasurementEntry grant={selectedGrant} />}<div className="section-grid">{pilotOpen("guest_mode") && <CollapsibleSection title="Mode invité" icon="idcard" hint="Patient sans téléphone"><ProfessionalGuestAccess onReady={openGuestGrant} /></CollapsibleSection>}{tiles}</div></section>{rdvOpen && selectedGrant && pilotOpen("appointments") && <ProfessionalGiveAppointment
    grantId={selectedGrant.id}
    patientName={selectedGrant.patient_name || `Accès ${selectedGrant.reference}`}
    defaultReason={reason}
    onClose={() => setRdvOpen(false)}
    onGiven={(appointment) => {
      setRdvOpen(false);
      setRdvNotice(`RDV donné à ${appointment.patient_name || selectedGrant.patient_name || "ce patient"} : ${new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(appointment.starts_at))}.`);
    }}
  />}</div>;
}
