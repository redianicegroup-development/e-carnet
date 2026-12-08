"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { apiGet, apiPost } from "../infrastructure/api/client";
import { AD_SLIDE_MS, AD_TAP_PX, adAllowedOn, adIsClosed, adSlidesFrom, closeAd, nextSlide, stillUrl, swipeStep, type AdSlide } from "../lib/ad-banner";
import type { SpaceId } from "../lib/spaces";
import { usePilotFeature } from "./shell/usePilot";
import "./ad-banner.css";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const update = () => setHidden(document.visibilityState === "hidden");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return hidden;
}

/* Bannières « Sponsorisé » des quatre espaces (patient, professionnel, établissement, laboratoire), montées UNE fois par la coquille.
   Autant de bannières que l'administrateur en publie : elles défilent toutes seules toutes les 4 secondes (se balaient aussi du doigt, ou par les pastilles).
   Le défilement s'arrête au survol, au toucher, au focus, quand l'onglet est caché, et n'existe pas pour qui demande moins d'animations
   (alors la première image seulement des GIF est montrée). Fixée sous l'en-tête, visible d'un onglet à l'autre, fermable par la petite croix :
   la fermeture tient jusqu'à la prochaine connexion. Jamais dans le carnet, la consultation, le QR, la carte d'urgence ni les dossiers (voir lib/ad-banner.ts).
   Aucun ciblage : tout le monde voit les mêmes. « ads » est une fonction du pilote 1 ; ADS_ENABLED coupe la diffusion côté serveur.
   Les GIF animés sont servis en WebP animé par le serveur : un simple <img> suffit. */
export function SpaceBanner({ space, accountId }: { space: SpaceId; accountId: string }) {
  const open = usePilotFeature("ads");
  const pathname = usePathname();
  const reduced = usePrefersReducedMotion();
  const hidden = useDocumentHidden();
  const [closed, setClosed] = useState(false);
  const [slides, setSlides] = useState<AdSlide[]>([]);
  const [index, setIndex] = useState(0);
  const [reached, setReached] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const requested = useRef(false);
  const counted = useRef(new Set<string>());
  const dock = useRef<HTMLElement>(null);
  const swipe = useRef<{ x: number; id: number } | null>(null);
  const moved = useRef(false);
  const wanted = open && adAllowedOn(space, pathname ?? "") && !closed;
  const shown = wanted && slides.length > 0;

  // Lu après le montage : pas de stockage pendant le rendu serveur.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- lecture du stockage de session après le montage.
  useEffect(() => { setClosed(adIsClosed(accountId)); }, [accountId]);

  // Une seule demande pour toute la session de la coquille, même en changeant d'onglet.
  useEffect(() => {
    if (!wanted || requested.current) return;
    requested.current = true;
    apiGet<unknown>("/api/v1/advertising/banner/")
      .then((data) => {
        const list = adSlidesFrom(data);
        counted.current = new Set(list.slice(0, 1).map((slide) => slide.id)); // la première est comptée par le serveur à cette demande
        setSlides(list);
        setIndex(0);
        setReached(0);
      })
      .catch(() => { requested.current = false; });
  }, [wanted]);

  const show = useCallback((target: number) => {
    setIndex(target);
    setReached((value) => Math.max(value, target));
  }, []);

  // Chaque bannière suivante est comptée quand elle s'affiche vraiment (jamais de compte pour une bannière qu'on n'a pas vue).
  useEffect(() => {
    if (!shown) return;
    const slide = slides[index];
    if (!slide || counted.current.has(slide.id)) return;
    counted.current.add(slide.id);
    void apiPost(`/api/v1/advertising/banners/${slide.id}/impression/`, {}).catch(() => undefined);
  }, [shown, slides, index]);

  const paused = hovered || focused || drag !== null || hidden;
  const playing = shown && slides.length > 1 && !paused && !reduced;
  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setTimeout(() => show(nextSlide(index, slides.length)), AD_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [playing, index, slides.length, show]);

  // Colle la bannière sous l'en-tête mobile (dont la hauteur varie avec l'encoche) et garde les ancres visibles.
  useLayoutEffect(() => {
    const element = dock.current;
    if (!shown || !element) return undefined;
    const header = element.closest("main")?.querySelector<HTMLElement>(".space-mobile-header") ?? null;
    const root = document.documentElement;
    const measure = () => {
      element.style.setProperty("--ad-dock-top", `${header ? header.offsetHeight : 0}px`);
      root.style.setProperty("--ad-dock-h", `${element.offsetHeight}px`);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return () => { root.style.removeProperty("--ad-dock-h"); };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (header) observer.observe(header);
    return () => { observer.disconnect(); root.style.removeProperty("--ad-dock-h"); };
  }, [shown]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (slides.length < 2 || (event.pointerType === "mouse" && event.button !== 0)) return;
    swipe.current = { x: event.clientX, id: event.pointerId };
    moved.current = false;
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    const delta = event.clientX - start.x;
    if (Math.abs(delta) > AD_TAP_PX) { moved.current = true; setDrag(delta); }
  }
  function endSwipe(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    swipe.current = null;
    setDrag(null);
    if (cancelled) return;
    const step = swipeStep(event.clientX - start.x);
    if (step !== 0) show(nextSlide(index, slides.length, step));
  }

  if (!shown) return null;
  const before = nextSlide(index, slides.length, -1);
  const after = nextSlide(index, slides.length, 1);
  const multiple = slides.length > 1;
  return (
    <aside ref={dock} className="ad-dock" aria-label="Publicité">
      <div
        className="ad-dock__frame"
        aria-roledescription={multiple ? "carrousel" : undefined}
        onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
        onPointerLeave={(event) => { if (event.pointerType === "mouse") setHovered(false); }}
        onFocus={() => setFocused(true)}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}
      >
        <span className="ad-banner__tag">{slides[index].label}</span>
        <div
          className="ad-dock__viewport"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => endSwipe(event, false)}
          onPointerCancel={(event) => endSwipe(event, true)}
          onPointerLeave={(event) => { if (event.pointerType === "mouse") endSwipe(event, false); }}
        >
          <div
            className="ad-dock__track"
            aria-live={playing ? "off" : "polite"}
            style={{ transform: `translateX(calc(${-index * 100}% + ${drag ?? 0}px))`, transition: drag === null ? undefined : "none" }}
          >
            {slides.map((slide, position) => {
              const armed = position <= reached + 1 || position === before || position === after; // celle qui vient est déjà chargée
              const still = reduced && slide.animated;
              const picture = armed ? (
                <picture>
                  <source media="(max-width: 640px)" srcSet={still ? stillUrl(slide.mobile_url) : slide.mobile_url} />
                  <img src={still ? stillUrl(slide.desktop_url) : slide.desktop_url} alt={slide.alt_text} width={1500} height={500} decoding="async" draggable={false} />
                </picture>
              ) : null;
              const active = position === index;
              return (
                <div key={slide.id} className="ad-dock__slide" role="group" aria-roledescription="diapositive" aria-label={`${position + 1} sur ${slides.length}`} aria-hidden={active ? undefined : true}>
                  {slide.link_url
                    ? <a
                        className="ad-banner__link"
                        href={slide.link_url}
                        target="_blank"
                        rel="noopener noreferrer sponsored"
                        tabIndex={active ? undefined : -1}
                        draggable={false}
                        onClick={(event) => {
                          if (moved.current) { event.preventDefault(); moved.current = false; return; } // un glissement n'est pas un clic
                          void apiPost(`/api/v1/advertising/banners/${slide.id}/click/`, {}).catch(() => undefined);
                        }}
                      >{picture}</a>
                    : picture}
                </div>
              );
            })}
          </div>
        </div>
        {multiple && (
          <div className="ad-dock__dots">
            {slides.map((slide, position) => (
              <button key={slide.id} type="button" className="ad-dock__dot" aria-label={`Bannière ${position + 1} sur ${slides.length}`} aria-current={position === index ? "true" : undefined} onClick={() => show(position)} />
            ))}
          </div>
        )}
        <button type="button" className="ad-dock__close" aria-label="Fermer la publicité" onClick={() => { closeAd(accountId); setClosed(true); }}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
        </button>
      </div>
      <p className="ad-banner__note muted">Cette publicité n’utilise pas vos données de santé.</p>
    </aside>
  );
}
