"use client";

import { DragEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiGet, apiPost, apiUpload } from "../infrastructure/api/client";
import { formatWhen } from "./access/access-history";
import { useConfirm } from "./modal/ConfirmProvider";
import { useOutcome } from "./modal/OutcomeProvider";
import { Icon } from "./ui/Icon";
import { KpiSection, KpiStat } from "./dashboard/SpaceKpis";
import "./ad-banner.css";

type State = "scheduled" | "live" | "ended" | "withdrawn";
type Banner = { id: string; starts_at: string; ends_at: string; state: State; impressions: number; clicks: number; animated?: boolean; desktop_url: string; mobile_url: string };
type Published = { overlaps: number; animated?: boolean; notice?: string };
type Listing = { ads_enabled: boolean; items: Banner[] };

const ACCEPTED = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_BYTES = 5 * 1024 * 1024;
/* Image ordinateur (7:1) : une image fixe doit faire 1400 × 200 px au moins ; un GIF animé (souvent plus petit) 700 × 100 px. Même règle que le serveur (images.py).
   Image mobile (3:1, facultative) : 600 × 200 px au moins, 450 × 150 px pour un GIF animé. */
const MIN_STILL = { w: 1400, h: 200 };
const MIN_ANIMATED = { w: 700, h: 100 };
const MIN_MOBILE = { w: 600, h: 200 };
const MIN_MOBILE_ANIMATED = { w: 450, h: 150 };
const STATE_LABEL: Record<State, string> = { scheduled: "Programmée", live: "En ligne", ended: "Terminée", withdrawn: "Retirée" };
const STATE_BADGE: Record<State, string> = { scheduled: "declared", live: "verified", ended: "measured", withdrawn: "contested" };

function localInput(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/* Vignette d'une bannière de la liste. L'image vient de la route d'aperçu de la console ; si elle ne charge pas (réseau, bannière supprimée),
   on affiche un repli lisible plutôt que l'icône d'image cassée avec son texte alternatif. */
function BannerThumb({ src, wide }: { src: string; wide?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={wide ? "ad-frame ad-frame--thumb ad-frame--wide" : "ad-frame ad-frame--thumb"}>
      {failed
        ? <span className="ad-frame__fallback" role="img" aria-label="Aperçu indisponible">Aperçu indisponible</span>
        : <img src={src} alt="Bannière sponsorisée" loading="lazy" onError={() => setFailed(true)} />}
    </div>
  );
}

/* Console → Bannières : une image ordinateur (bandeau fin 7:1, 2100 × 300 px conseillé), une image mobile facultative (3:1, 750 × 250 px), deux aperçus, une période, « Publier ».
   Sans image mobile, la version mobile est tirée de l'image ordinateur. */
export function AdminBannersClient() {
  const confirm = useConfirm();
  const outcome = useOutcome();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [mobileFile, setMobileFile] = useState<File | null>(null);
  const [mobilePreview, setMobilePreview] = useState("");
  const [mobileNatural, setMobileNatural] = useState<{ w: number; h: number } | null>(null);
  const mobileInput = useRef<HTMLInputElement>(null);
  const [start, setStart] = useState(() => localInput(new Date()));
  const [end, setEnd] = useState(() => localInput(new Date(Date.now() + 30 * 86400000)));
  const [fx, setFx] = useState(50);
  const [fy, setFy] = useState(50);

  const load = useCallback(async () => {
    try { setListing(await apiGet<Listing>("/api/v1/advertising/admin/banners/")); setError(""); }
    catch (caught) { setError(caught instanceof ApiError ? caught.message : "Impossible de charger les bannières."); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- chargement initial depuis l’API.
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => () => { if (mobilePreview) URL.revokeObjectURL(mobilePreview); }, [mobilePreview]);

  function pick(next: File | null) {
    if (next && !ACCEPTED.includes(next.type)) { setError("Format non accepté : choisissez une image PNG, JPG, WebP ou GIF."); return; }
    if (next && next.size > MAX_BYTES) { setError("Image trop lourde : 5 Mo au plus."); return; }
    setError("");
    if (preview) URL.revokeObjectURL(preview);
    setFile(next); setNatural(null); setFx(50); setFy(50);
    setPreview(next ? URL.createObjectURL(next) : "");
    if (!next && input.current) input.current.value = "";
  }
  function pickMobile(next: File | null) {
    if (next && !ACCEPTED.includes(next.type)) { setError("Format non accepté : choisissez une image PNG, JPG, WebP ou GIF."); return; }
    if (next && next.size > MAX_BYTES) { setError("Image trop lourde : 5 Mo au plus."); return; }
    setError("");
    if (mobilePreview) URL.revokeObjectURL(mobilePreview);
    setMobileFile(next); setMobileNatural(null);
    setMobilePreview(next ? URL.createObjectURL(next) : "");
    if (!next && mobileInput.current) mobileInput.current.value = "";
  }
  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault(); setDragging(false);
    pick(event.dataTransfer.files?.[0] ?? null);
  }

  const ratioOk = natural ? Math.abs(natural.w / natural.h - 7) < 0.1 : true;
  const isGif = file?.type === "image/gif";
  const minimum = isGif ? MIN_ANIMATED : MIN_STILL;
  const tooSmall = natural ? natural.w < minimum.w || natural.h < minimum.h : false;
  const mobileMinimum = mobileFile?.type === "image/gif" ? MIN_MOBILE_ANIMATED : MIN_MOBILE;
  const mobileTooSmall = mobileNatural ? mobileNatural.w < mobileMinimum.w || mobileNatural.h < mobileMinimum.h : false;
  const mobileRatioOk = mobileNatural ? Math.abs(mobileNatural.w / mobileNatural.h - 3) < 0.03 : true;
  const position = `${fx}% ${fy}%`;

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!file) { setError("Importez l’image de la bannière."); return; }
    const form = new FormData();
    form.append("image", file);
    if (mobileFile) form.append("image_mobile", mobileFile);
    form.append("starts_at", new Date(start).toISOString()); form.append("ends_at", new Date(end).toISOString());
    form.append("focus_x", String(fx / 100)); form.append("focus_y", String(fy / 100));
    setBusy(true); setError(""); setMessage("");
    try {
      const created = await apiUpload<Published>("/api/v1/advertising/admin/banners/", form);
      pick(null); pickMobile(null);
      await load();
      const together = created.overlaps > 0 ? `${created.overlaps} autre${created.overlaps > 1 ? "s" : ""} bannière${created.overlaps > 1 ? "s sont" : " est"} programmée${created.overlaps > 1 ? "s" : ""} à la même période : elles défilent ensemble, toutes les 4 secondes (8 au plus).` : "";
      void outcome.success({ title: created.notice ? "Bannière publiée en image fixe" : "Bannière publiée", message: "Elle s’affichera sur l’accueil des espaces patient, professionnel, établissement et laboratoire, sur la période choisie.", note: [created.notice, together].filter(Boolean).join(" ") || undefined });
    } catch (caught) { void outcome.failure(caught, { title: "Bannière non publiée", fallback: "La publication a échoué. Votre image est conservée : vérifiez le format (7:1, 1400 × 200 px au minimum ; 700 × 100 px pour un GIF animé) puis réessayez." }); }
    finally { setBusy(false); }
  }

  async function withdraw(item: Banner) {
    if (!(await confirm({ title: "Retirer cette bannière ?", message: "Elle disparaît tout de suite de l’accueil des quatre espaces.", note: "Les compteurs sont conservés.", confirmLabel: "Retirer", tone: "danger" }))) return;
    try { await apiPost(`/api/v1/advertising/admin/banners/${item.id}/withdraw/`, {}); await load(); void outcome.success({ title: "Bannière retirée", message: "Elle a disparu de l’accueil des quatre espaces. Les compteurs sont conservés." }); }
    catch (caught) { void outcome.failure(caught, { title: "Bannière non retirée", fallback: "Le retrait a échoué : la bannière reste en ligne. Réessayez tout de suite." }); }
  }

  return (
    <div className="stack-lg">
      <KpiSection label="Indicateurs des bannières">
        <KpiStat featured icon="globe" label="En ligne" value={listing ? listing.items.filter((item) => item.state === "live").length : null} hint={listing && !listing.ads_enabled ? "Diffusion éteinte sur ce serveur" : "Elles défilent dans les quatre espaces"} />
        <KpiStat icon="clock" label="Programmées" value={listing ? listing.items.filter((item) => item.state === "scheduled").length : null} hint="Pas encore commencées" />
        <KpiStat icon="eye" label="Affichages" value={listing ? listing.items.reduce((sum, item) => sum + item.impressions, 0) : null} hint="Toutes bannières confondues" />
        <KpiStat icon="link" label="Clics" value={listing ? listing.items.reduce((sum, item) => sum + item.clicks, 0) : null} hint={listing && listing.items.reduce((sum, item) => sum + item.impressions, 0) > 0 ? `${(listing.items.reduce((sum, item) => sum + item.clicks, 0) / listing.items.reduce((sum, item) => sum + item.impressions, 0) * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % des affichages` : "Aucun affichage mesuré"} />
      </KpiSection>
      <section className="card stack">
        <h2>Nouvelle bannière</h2>
        <p className="muted">Une seule image suffit : la version ordinateur (bandeau fin 7:1) et la version mobile (3:1) sont générées automatiquement. Minimum 1400 × 200 px. Pour maîtriser la version mobile, ajoutez une image mobile.</p>
        {listing && !listing.ads_enabled && <p className="notice" role="note">La diffusion est <strong>éteinte</strong> sur ce serveur (réglage <code>ADS_ENABLED</code>). Vous pouvez préparer des bannières : elles ne s’afficheront qu’une fois la diffusion allumée par l’hébergeur.</p>}
        <form className="ad-form" onSubmit={publish}>
          <label
            className="ad-drop" data-dragging={dragging ? "true" : undefined} data-filled={file ? "true" : undefined}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}
          >
            <input ref={input} className="ad-drop__input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => pick(event.target.files?.[0] ?? null)} />
            <span className="ad-drop__icon" aria-hidden="true"><Icon name="folder" size={26} /></span>
            {file
              ? <span className="ad-drop__text"><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(2)} Mo · touchez ou déposez une autre image pour remplacer</small></span>
              : <span className="ad-drop__text"><strong>{dragging ? "Relâchez pour déposer l’image" : "Déposez l’image ordinateur ici ou touchez pour la choisir"}</strong><small>7:1 · 2100 × 300 px conseillé · PNG, JPG, WebP ou GIF animé · 5 Mo au plus</small></span>}
          </label>
          {file && <button className="button small ad-drop__clear" type="button" onClick={() => pick(null)}>Retirer l’image</button>}
          <label className="ad-drop" data-filled={mobileFile ? "true" : undefined}>
            <input ref={mobileInput} className="ad-drop__input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => pickMobile(event.target.files?.[0] ?? null)} />
            <span className="ad-drop__icon" aria-hidden="true"><Icon name="folder" size={26} /></span>
            {mobileFile
              ? <span className="ad-drop__text"><strong>{mobileFile.name}</strong><small>{(mobileFile.size / 1024 / 1024).toFixed(2)} Mo · touchez pour remplacer l’image mobile</small></span>
              : <span className="ad-drop__text"><strong>Image mobile (facultative)</strong><small>3:1 · 750 × 250 px conseillé · sinon la version mobile est tirée de l’image ordinateur</small></span>}
          </label>
          {mobileFile && <button className="button small ad-drop__clear" type="button" onClick={() => pickMobile(null)}>Retirer l’image mobile</button>}
          {isGif && <p className="muted">GIF animé : l’animation est conservée (convertie en WebP animé, 900 Ko au plus sur ordinateur et 450 Ko sur mobile). Idéal : 2100 × 300 px ; 700 × 100 px au minimum.</p>}
          {preview && (
            <>
              {tooSmall && <p className="notice" role="alert">Image trop petite : {minimum.w} × {minimum.h} px au minimum.</p>}
              {mobileTooSmall && <p className="notice" role="alert">Image mobile trop petite : {mobileMinimum.w} × {mobileMinimum.h} px au minimum.</p>}
              {mobileFile && !mobileRatioOk && <p className="notice">L’image mobile n’est pas en 3:1, elle sera recadrée au centre.</p>}
              {(!ratioOk || !mobileFile) && (
                <div className="stack">
                  {!ratioOk && <p className="notice">Cette image n’est pas en 7:1, la version ordinateur sera recadrée. Réglez le cadrage.</p>}
                  {!mobileFile && <p className="muted">Sans image mobile, la version mobile reprend une partie de cette image : réglez le cadrage ou ajoutez une image mobile.</p>}
                  <label className="field">Cadrage horizontal<input type="range" min={0} max={100} value={fx} onChange={(event) => setFx(Number(event.target.value))} /></label>
                  <label className="field">Cadrage vertical<input type="range" min={0} max={100} value={fy} onChange={(event) => setFy(Number(event.target.value))} /></label>
                </div>
              )}
              <div className="ad-previews">
                <figure><div className="ad-frame ad-frame--desktop"><img src={preview} alt="" style={{ objectPosition: position }} onLoad={(event) => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} /></div><figcaption className="muted">Aperçu ordinateur</figcaption></figure>
                <figure><div className="ad-frame ad-frame--mobile"><img src={mobilePreview || preview} alt="" style={{ objectPosition: mobileFile ? "50% 50%" : position }} onLoad={mobileFile ? (event) => setMobileNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight }) : undefined} /></div><figcaption className="muted">Aperçu mobile</figcaption></figure>
              </div>
            </>
          )}
          <div className="field-pair">
            <label className="field">Début<input type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} required /></label>
            <label className="field">Fin<input type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} required /></label>
          </div>
          <p className="muted">Plusieurs bannières à la même période : elles défilent ensemble dans les espaces, toutes les 4 secondes (8 au plus), et se balayent du doigt.</p>
          <p className="muted">Pas de ciblage par donnée de santé. Pas de produit ni de traitement de santé dans cette première version.</p>
          {error && <p className="notice" role="alert">{error}</p>}
          {message && <p className="notice" role="status">{message}</p>}
          <button className="button primary" type="submit" disabled={busy || !file}>{busy ? "Publication…" : "Publier la bannière"}</button>
        </form>
      </section>

      <section className="card stack">
        <h2>Bannières</h2>
        {!listing && !error && <p className="muted">Chargement…</p>}
        {listing && listing.items.length === 0 && <p className="muted">Aucune bannière pour le moment.</p>}
        <ul className="ad-list">
          {listing?.items.map((item) => (
            <li key={item.id} className="card">
              <BannerThumb src={item.desktop_url} wide />
              <BannerThumb src={item.mobile_url} />
              <div><span className={`badge ${STATE_BADGE[item.state]}`}>{STATE_LABEL[item.state]}</span>{item.animated && <> <span className="badge declared">Animée</span></>}</div>
              <p className="muted">Du {formatWhen(item.starts_at)} au {formatWhen(item.ends_at)}. {item.impressions} affichages, {item.clicks} clics.</p>
              {(item.state === "live" || item.state === "scheduled") && <button type="button" className="button" onClick={() => void withdraw(item)}>Retirer</button>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
