"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./info-tip.css";

/* Petit « i » qui ouvre une explication courte, à la place d'un texte écrit en toutes lettres (tuiles, titres de section).
   La bulle est rendue dans <body> en position fixe : une tuile qui bouge au survol (transform) ou une fenêtre qui coupe son contenu
   (overflow) ne la décale ni ne la tronque. Elle se place sous le « i » et remonte au-dessus s'il n'y a pas la place ; elle reste dans l'écran.
   Fermeture : second appui, Échap (le focus revient au « i ») ou appui ailleurs. */
const GAP = 8;
const MARGIN = 12;

type Place = { top: number; left: number; above: boolean };

export function InfoTip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const bubbleId = useId();

  const measure = useCallback(() => {
    const anchor = button.current?.getBoundingClientRect();
    const box = bubble.current?.getBoundingClientRect();
    if (!anchor || !box) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const left = Math.min(Math.max(MARGIN, anchor.left + anchor.width / 2 - box.width / 2), Math.max(MARGIN, width - box.width - MARGIN));
    const below = anchor.bottom + GAP;
    const above = below + box.height > height - MARGIN && anchor.top - GAP - box.height > MARGIN;
    setPlace({ top: above ? anchor.top - GAP - box.height : below, left, above });
  }, []);

  useLayoutEffect(() => {
    if (!open) { setPlace(null); return; }
    measure();
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (button.current?.contains(target) || bubble.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // Échap ferme la bulle, pas la fenêtre qui la contient
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, measure]);

  return (
    <span className={`info-tip${className ? ` ${className}` : ""}`} data-open={open ? "true" : undefined}>
      <button
        ref={button}
        type="button"
        className="info-tip__button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? bubbleId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">i</span>
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={bubble}
          id={bubbleId}
          className="info-tip__bubble"
          role="note"
          aria-label={label}
          data-above={place?.above ? "true" : undefined}
          style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: "hidden" }}
        >
          {children}
        </div>,
        document.body,
      )}
    </span>
  );
}

/* En-tête court d'une section de paramètres : le sur-titre reste écrit, l'explication passe dans le « i ». */
export function SectionIntro({ eyebrow, children }: { eyebrow: string; children: ReactNode }) {
  return (
    <div className="section-intro">
      <span className="eyebrow">{eyebrow}</span>
      <InfoTip label={`Plus d’informations : ${eyebrow}`}>{children}</InfoTip>
    </div>
  );
}
