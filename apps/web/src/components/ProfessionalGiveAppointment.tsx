"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { apiPost } from "../infrastructure/api/client";
import { PanelDialog } from "./modal/PanelDialog";

/* Bouton « RDV » de la consultation : le médecin fixe le prochain rendez-vous du patient dont il tient l'accès.
   Le rendez-vous est confirmé d'office (c'est le médecin qui le donne) ; le patient le reçoit dans son agenda avec une notification. */
export type GivenAppointment = { id: string; starts_at: string; ends_at: string | null; reason: string; status: string; patient_name?: string };

const DURATIONS = [
  { value: "0", label: "Sans durée" },
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "45", label: "45 min" },
  { value: "60", label: "1 h" },
];
const REASON_MAX = 240;

function pad(value: number) { return String(value).padStart(2, "0"); }
function localDate(date: Date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }

export function ProfessionalGiveAppointment({ grantId, patientName, defaultReason = "", onClose, onGiven }: {
  grantId: string; patientName: string; defaultReason?: string; onClose: () => void; onGiven: (appointment: GivenAppointment) => void;
}) {
  const today = useMemo(() => localDate(new Date()), []);
  const tomorrow = useMemo(() => { const value = new Date(); value.setDate(value.getDate() + 1); return localDate(value); }, []);
  const [day, setDay] = useState(tomorrow);
  const [time, setTime] = useState("09:00");
  const [duration, setDuration] = useState("30");
  const [reason, setReason] = useState(defaultReason.slice(0, REASON_MAX) || "Consultation de suivi");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const start = new Date(`${day}T${time}`);
    if (Number.isNaN(start.getTime())) { setError("Choisissez une date et une heure valides."); return; }
    if (start.getTime() <= Date.now()) { setError("Le rendez-vous doit être dans le futur."); return; }
    if (!reason.trim()) { setError("Indiquez le motif du rendez-vous."); return; }
    const minutes = Number(duration);
    const end = minutes > 0 ? new Date(start.getTime() + minutes * 60_000) : null;
    setBusy(true);
    try {
      const appointment = await apiPost<GivenAppointment>(`/api/v1/patient/care/professional/access-grants/${grantId}/appointments/`, {
        starts_at: start.toISOString(),
        ends_at: end ? end.toISOString() : null,
        reason: reason.trim(),
      });
      onGiven(appointment);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Le rendez-vous n’a pas pu être enregistré.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PanelDialog title="Donner un rendez-vous" lead={<>Pour <strong>{patientName}</strong>. Il le reçoit dans son agenda, déjà confirmé.</>} onClose={onClose}>
      <form className="stack" onSubmit={(event) => void submit(event)} aria-describedby={error ? errorId : undefined} noValidate>
        <div className="grid two">
          <label className="field"><span>Date</span><input type="date" min={today} value={day} onChange={(event) => setDay(event.target.value)} required disabled={busy} /></label>
          <label className="field"><span>Heure</span><input type="time" step={300} value={time} onChange={(event) => setTime(event.target.value)} required disabled={busy} /></label>
        </div>
        <label className="field"><span>Durée</span><select value={duration} onChange={(event) => setDuration(event.target.value)} disabled={busy}>{DURATIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label className="field"><span>Motif</span><input value={reason} maxLength={REASON_MAX} onChange={(event) => setReason(event.target.value)} required disabled={busy} /></label>
        {error && <p id={errorId} className="status" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>Annuler</button>
          <button type="submit" className="button primary" disabled={busy}>{busy ? "Enregistrement…" : "Donner le rendez-vous"}</button>
        </div>
      </form>
    </PanelDialog>
  );
}
