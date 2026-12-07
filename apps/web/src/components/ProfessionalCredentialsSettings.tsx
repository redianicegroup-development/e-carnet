"use client";

import { useEffect, useRef, useState } from "react";
import { apiDelete, apiUploadPatch } from "../infrastructure/api/client";
import { InkCapture } from "./InkCapture";
import { useConfirm } from "./modal/ConfirmProvider";
import { useOutcome } from "./modal/OutcomeProvider";
import { SectionIntro } from "./ui/InfoTip";
import { useSealImage, type SealKind } from "./useSealImage";
import { OnboardingNav } from "./onboarding/OnboardingChrome";
import "./ink-capture.css";

export type Credentials = {
  professional_identifier: string;
  stamp_uploaded: boolean;
  signature_uploaded: boolean;
};

export type Pending = { file: File; url: string };
type Props = {
  profile: Credentials;
  onSaved: (profile: Credentials) => void;
  /** « onboarding » : étape facultative avec « Passer » ; « settings » : modale des paramètres. */
  variant?: "settings" | "onboarding";
  /** Appelé en onboarding après l'enregistrement ou « Passer ». */
  onDone?: () => void;
  /** Libellé de l'étiquette en onboarding (par défaut « Étape facultative »). */
  eyebrow?: string;
  /** Page du bouton « Retour » en onboarding. */
  backHref?: string;
};

type SealCopy = { title: string; add: string; replace: string; saved: string; none: string; removeTitle: string };
const COPY: Record<SealKind, SealCopy> = {
  stamp: { title: "Cachet personnel", add: "Ajouter mon cachet", replace: "Remplacer le cachet", saved: "Cachet enregistré.", none: "Aucun cachet", removeTitle: "Retirer votre cachet ?" },
  signature: { title: "Signature personnelle", add: "Ajouter ma signature", replace: "Remplacer la signature", saved: "Signature enregistrée.", none: "Aucune signature", removeTitle: "Retirer votre signature ?" },
};
/** Libellés du cachet et de la signature de la STRUCTURE (« Informations administratives »). */
export const ESTABLISHMENT_SEAL_COPY: Record<SealKind, SealCopy> = {
  stamp: { title: "Cachet de l’établissement", add: "Ajouter le cachet", replace: "Remplacer le cachet", saved: "Cachet enregistré.", none: "Aucun cachet", removeTitle: "Retirer le cachet de l’établissement ?" },
  signature: { title: "Signature de l’établissement", add: "Ajouter la signature", replace: "Remplacer la signature", saved: "Signature enregistrée.", none: "Aucune signature", removeTitle: "Retirer la signature de l’établissement ?" },
};

/** Un cachet ou une signature : aperçu, « Ajouter / Remplacer », « Retirer ». Sert au professionnel (par défaut) et à la structure (`endpoint` et `copy`). */
export function SealField({ kind, uploaded, pending, refreshKey, busy, open, onOpen, onClose, onPick, onDiscard, onRemoveSaved, endpoint, copy: copyOverride, hint }: {
  kind: SealKind; uploaded: boolean; pending: Pending | undefined; refreshKey: number; busy: boolean; open: boolean;
  onOpen: () => void; onClose: () => void; onPick: (file: File) => void; onDiscard: () => void; onRemoveSaved: () => void;
  endpoint?: string; copy?: SealCopy; hint?: { pending: string; none: string };
}) {
  const saved = useSealImage(kind, uploaded && !pending, refreshKey, endpoint);
  const shown = pending?.url ?? saved;
  const copy = copyOverride ?? COPY[kind];
  const holder = useRef<HTMLDivElement>(null);
  /* Après « Utiliser » le panneau de capture disparaît : on ramène l'aperçu choisi (et son message « Enregistrer ») dans la zone visible. */
  function revealChoice() {
    window.setTimeout(() => holder.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 80);
  }
  return <div className="seal-field" ref={holder}>
    <span className="seal-field__label">{copy.title}</span>
    <div className="seal-field__row">
      {shown ? <div className="seal-preview"><img src={shown} alt={`${copy.title}, aperçu`} /></div> : <div className="seal-preview seal-preview--empty">{uploaded ? "Chargement de l’aperçu…" : copy.none}</div>}
      <div className="seal-field__actions">
        <button type="button" className="button" onClick={onOpen} disabled={busy || open}>{pending || uploaded ? copy.replace : copy.add}</button>
        {pending && <button type="button" className="button" onClick={onDiscard} disabled={busy}>Annuler ce choix</button>}
        {!pending && uploaded && <button type="button" className="button danger" onClick={onRemoveSaved} disabled={busy}>Retirer</button>}
      </div>
    </div>
    <small className={pending ? "seal-field__ready" : "muted"} role={pending ? "status" : undefined}>{pending ? (hint?.pending ?? "Nouveau fichier prêt : cliquez sur « Enregistrer » pour l’utiliser sur vos consultations et ordonnances.") : uploaded ? copy.saved : (hint?.none ?? "Une signature ou un cachet est requis pour valider une consultation.")}</small>
    {open && <InkCapture kind={kind} onCancel={onClose} onUse={(file) => { onPick(file); onClose(); revealChoice(); }} />}
  </div>;
}

/** Brouillon des informations d'ordonnance : cachet et signature en attente d'enregistrement (le numéro d'ordre n'est plus demandé).
    Commun aux paramètres, à l'étape facultative « cachet et signature » et au bloc unique de l'étape 3 d'un professionnel. */
export function useCredentialsDraft(profile: Credentials, onSaved: (profile: Credentials) => void) {
  const confirm = useConfirm();
  const outcome = useOutcome();
  const [pending, setPending] = useState<Partial<Record<SealKind, Pending>>>({});
  const [open, setOpen] = useState<SealKind | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const urls = useRef<string[]>([]);

  useEffect(() => () => { urls.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  const changed = Boolean(pending.stamp) || Boolean(pending.signature);

  function pick(kind: SealKind, file: File) {
    const previous = pending[kind];
    if (previous) URL.revokeObjectURL(previous.url);
    const url = URL.createObjectURL(file);
    urls.current.push(url);
    setPending((current) => ({ ...current, [kind]: { file, url } }));
    setMessage("");
  }

  function discard(kind: SealKind) {
    const previous = pending[kind];
    if (previous) URL.revokeObjectURL(previous.url);
    setPending((current) => ({ ...current, [kind]: undefined }));
  }

  async function removeSaved(kind: SealKind) {
    const lastOne = !(kind === "stamp" ? profile.signature_uploaded : profile.stamp_uploaded);
    const ok = await confirm({
      title: COPY[kind].removeTitle,
      message: lastOne ? "C’est votre seul moyen de signer : sans signature ni cachet, vous ne pourrez plus valider de consultation tant que vous n’en aurez pas ajouté un nouveau." : "Il ne sera plus apposé sur vos prochaines consultations ni ordonnances.",
      note: "Les consultations et ordonnances déjà signées gardent ce qui y figurait au moment de la signature, pour toujours. Vous pourrez en déposer un nouveau à tout moment.",
      confirmLabel: "Retirer",
      cancelLabel: "Garder",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setMessage("");
    try {
      const next = await apiDelete<Credentials>(`/api/v1/professionals/credentials/${kind}/`);
      onSaved(next);
      setVersion((value) => value + 1);
      void outcome.success({
        title: kind === "stamp" ? "Cachet retiré" : "Signature retirée",
        message: kind === "stamp" ? "Votre cachet ne sera plus apposé sur vos prochaines consultations ni ordonnances." : "Votre signature ne sera plus apposée sur vos prochaines consultations ni ordonnances.",
        note: "Ce qui est déjà signé garde ce qui y figurait. Vous pouvez en déposer un nouveau à tout moment.",
      });
    } catch (error) {
      void outcome.failure(error, { title: kind === "stamp" ? "Cachet non retiré" : "Signature non retirée", fallback: "Le retrait a échoué. Votre " + (kind === "stamp" ? "cachet" : "signature") + " est toujours enregistré(e) : réessayez dans un instant." });
    } finally {
      setBusy(false);
    }
  }

  /** Envoie les images choisies (espace professionnel). Lève l'erreur de l'API ; à l'appelant d'afficher le message. */
  async function upload() {
    const form = new FormData();
    if (pending.stamp) form.append("stamp", pending.stamp.file);
    if (pending.signature) form.append("signature", pending.signature.file);
    const saved = await apiUploadPatch<Credentials>("/api/v1/professionals/credentials/", form);
    onSaved(saved);
    setPending({});
    setOpen(null);
    setVersion((value) => value + 1);
    return saved;
  }

  return { pending, open, setOpen, version, busy, setBusy, message, setMessage, changed, pick, discard, removeSaved, upload };
}
export type CredentialsDraft = ReturnType<typeof useCredentialsDraft>;

/** Cachet et signature. À mettre dans un <form>. */
export function CredentialFields({ draft, profile }: { draft: CredentialsDraft; profile: Credentials }) {
  const { pending, open, setOpen, version, busy } = draft;
  return <>
    <SealField kind="stamp" uploaded={profile.stamp_uploaded} pending={pending.stamp} refreshKey={version} busy={busy} open={open === "stamp"} onOpen={() => setOpen("stamp")} onClose={() => setOpen(null)} onPick={(file) => draft.pick("stamp", file)} onDiscard={() => draft.discard("stamp")} onRemoveSaved={() => void draft.removeSaved("stamp")} />
    <SealField kind="signature" uploaded={profile.signature_uploaded} pending={pending.signature} refreshKey={version} busy={busy} open={open === "signature"} onOpen={() => setOpen("signature")} onClose={() => setOpen(null)} onPick={(file) => draft.pick("signature", file)} onDiscard={() => draft.discard("signature")} onRemoveSaved={() => void draft.removeSaved("signature")} />
  </>;
}

export function ProfessionalCredentialsSettings({ profile, onSaved, variant = "settings", onDone, eyebrow, backHref = "/professionnel/onboarding" }: Props) {
  const onboarding = variant === "onboarding";
  const outcome = useOutcome();
  const draft = useCredentialsDraft(profile, onSaved);
  const { busy, message } = draft;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.changed) {
      if (onboarding) onDone?.();
      else draft.setMessage("Aucun changement à enregistrer.");
      return;
    }
    const saved = { stamp: Boolean(draft.pending.stamp), signature: Boolean(draft.pending.signature) };
    draft.setBusy(true);
    draft.setMessage("");
    try {
      await draft.upload();
      // En onboarding la page avance toute seule : seul l'échec mérite un modal. Dans les paramètres, le résultat est confirmé noir sur blanc.
      if (onboarding) onDone?.();
      else void outcome.success({
        title: saved.stamp && saved.signature ? "Cachet et signature enregistrés" : saved.stamp ? "Cachet enregistré" : "Signature enregistrée",
        message: saved.stamp && saved.signature ? "Votre cachet et votre signature sont enregistrés." : saved.stamp ? "Votre cachet est enregistré." : "Votre signature est enregistrée.",
        note: "Ils seront apposés sur vos prochaines consultations validées et sur vos ordonnances.",
      });
    } catch (error) {
      void outcome.failure(error, { title: saved.stamp && saved.signature ? "Cachet et signature non enregistrés" : saved.stamp ? "Cachet non enregistré" : "Signature non enregistrée", fallback: "L’enregistrement a échoué. Votre choix est conservé à l’écran : vérifiez l’image (PNG ou JPG, taille raisonnable) puis réessayez." });
    } finally {
      draft.setBusy(false);
    }
  }

  return <form className="settings-modal-section" onSubmit={submit}>
    <SectionIntro eyebrow={onboarding ? eyebrow ?? "Étape facultative" : "Ordonnance"}>Votre signature et votre cachet figurent sur vos ordonnances. Pour valider une consultation, l’un des deux au moins est nécessaire. Ils sont apposés sur chaque consultation validée et y restent attachés, même si vous les remplacez ensuite.</SectionIntro>
    <h3>{onboarding ? "Votre cachet et votre signature" : "Signature et cachet"}</h3>
    <CredentialFields draft={draft} profile={profile} />
    {onboarding
      ? <OnboardingNav backHref={backHref} busy={busy} />
      : <div className={draft.changed ? "actions actions--sticky" : "actions"}><button className="button primary" type="submit" disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer"}</button></div>}
    {onboarding && <p className="muted">Vous pourrez les ajouter plus tard dans vos paramètres, ou au moment de valider votre première consultation.</p>}
    <p className="status" role="status" aria-live="polite">{message}</p>
  </form>;
}
