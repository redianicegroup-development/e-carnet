"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../../infrastructure/api/client";
import { OutcomeDialog } from "./OutcomeDialog";

export type OutcomeOptions = {
  title: string;
  message: string;
  /** Précision sous le message (ex. « Votre signature figurera sur vos prochaines ordonnances »). */
  note?: string;
  actionLabel?: string;
};

export type OutcomeApi = {
  /** Modal de réussite. La promesse se résout quand la personne la ferme : `await outcome.success(...)` avant de naviguer. */
  success: (options: OutcomeOptions) => Promise<void>;
  /** Modal d'échec avec son motif clair. */
  error: (options: OutcomeOptions) => Promise<void>;
  /** Raccourci pour un `catch` : affiche le message de l'API s'il existe (ApiError), sinon le texte de repli. */
  failure: (caught: unknown, options: { title: string; fallback: string; note?: string; actionLabel?: string }) => Promise<void>;
};

type Tone = "success" | "error";
type Pending = OutcomeOptions & { tone: Tone; resolve: () => void };

const OutcomeContext = createContext<OutcomeApi | null>(null);

/* Modal unique de résultat (succès / échec) pour tous les boutons qui modifient quelque chose : enregistrer, retirer, révoquer, valider…
   Même esprit que ConfirmProvider : un seul composant monté dans app/layout.tsx, pas d'état à recopier dans chaque écran.
   Si plusieurs résultats arrivent en même temps, ils s'affichent l'un après l'autre : aucun n'est perdu. */
export function OutcomeProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Pending[]>([]);
  const queueRef = useRef<Pending[]>([]);

  const push = useCallback((tone: Tone, options: OutcomeOptions) => new Promise<void>((resolve) => {
    const next = [...queueRef.current, { ...options, tone, resolve }];
    queueRef.current = next;
    setQueue(next);
  }), []);

  const close = useCallback(() => {
    const [current, ...rest] = queueRef.current;
    if (!current) return;
    queueRef.current = rest;
    setQueue(rest);
    current.resolve();
  }, []);

  useEffect(() => () => { queueRef.current.forEach((item) => item.resolve()); queueRef.current = []; }, []);

  const api = useMemo<OutcomeApi>(() => ({
    success: (options) => push("success", options),
    error: (options) => push("error", options),
    failure: (caught, { title, fallback, note, actionLabel }) => push("error", { title, message: caught instanceof ApiError && caught.message ? caught.message : fallback, note, actionLabel }),
  }), [push]);

  const current = queue[0];
  return (
    <OutcomeContext.Provider value={api}>
      {children}
      {current && <OutcomeDialog key={queue.length + current.title} tone={current.tone} title={current.title} message={current.message} note={current.note} actionLabel={current.actionLabel} onClose={close} />}
    </OutcomeContext.Provider>
  );
}

export function useOutcome(): OutcomeApi {
  const outcome = useContext(OutcomeContext);
  if (!outcome) throw new Error("useOutcome doit être utilisé sous <OutcomeProvider> (monté dans app/layout.tsx).");
  return outcome;
}
