"use client";

import { DragEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiGet, apiPost, apiUpload } from "../infrastructure/api/client";
import { UPLOAD_BUDGET_BYTES, prepareBannerImage } from "../lib/banner-image";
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

/* Toute image est acceptée : elle est allégée dans le navigateur, puis recadrée par le serveur (10:1 sur ordinateur, 3:1 sur mobile). */
const MAX_BYTES = 30 * 1024 * 1024;
/* Deux images obligatoires. Tailles conseillées pour rester net, jamais exigées (mêmes seuils que images.py).
   Ordinateur : image fixe 1600 × 160 px, GIF animé 800 × 80 px. Mobile : 600 × 200 px, 450 × 150 px pour un GIF animé. */
const MIN_STILL = { w: 1600, h: 160 };
const MIN_ANIMATED = { w: 800, h: 80 };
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

/* Console → Bannières : deux images obligatoires — ordinateur (bandeau fin 10:1, 2400 × 240 px conseillé) et mobile (3:1, 750 × 250 px) —, deux aperçus, une période, « Publier ». */
export function AdminBannersClient() {
  const confirm = useConfirm();
  const outcome = useOutcome();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [formatsOpen, setFormatsOpen] = useState(false);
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
  const [mobileDragging, setMobileDragging] = useState(false);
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
    if (next && !next.type.startsWith("image/")) { setError("Ce fichier n’est pas une image."); return; }
    if (next && next.size > MAX_BYTES) { setError("Image trop lourde : 30 Mo au plus."); return; }
    setError("");
    if (preview) URL.revokeObjectURL(preview);
    setFile(next); setNatural(null); setFx(50); setFy(50);
    setPreview(next ? URL.createObjectURL(next) : "");
    if (!next && input.current) input.current.value = "";
  }
  function pickMobile(next: File | null) {
    if (next && !next.type.startsWith("image/")) { setError("Ce fichier n’est pas une image."); return; }
    if (next && next.size > MAX_BYTES) { setError("Image trop lourde : 30 Mo au plus."); return; }
    setError("");
    if (mobilePreview) URL.revokeObjectURL(mobilePreview);
    setMobileFile(next); setMobileNatural(null);
    setMobilePreview(next ? URL.createObjectURL(next) : "");
    if (!next && mobileInput.current) mobileInput.current.value = "";
  }
  function dropMobile(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault(); setMobileDragging(false);
    pickMobile(event.dataTransfer.files?.[0] ?? null);
  }
  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault(); setDragging(false);
    pick(event.dataTransfer.files?.[0] ?? null);
  }

  const ratioOk = natural ? Math.abs(natural.w / natural.h - 10) < 0.15 : true;
  const isGif = file?.type === "image/gif";
  const minimum = isGif ? MIN_ANIMATED : MIN_STILL;
  const tooSmall = natural ? natural.w < minimum.w || natural.h < minimum.h : false;
  const mobileMinimum = mobileFile?.type === "image/gif" ? MIN_MOBILE_ANIMATED : MIN_MOBILE;
  const mobileTooSmall = mobileNatural ? mobileNatural.w < mobileMinimum.w || mobileNatural.h < mobileMinimum.h : false;
  const mobileRatioOk = mobileNatural ? Math.abs(mobileNatural.w / mobileNatural.h - 3) < 0.03 : true;
  const position = `${fx}% ${fy}%`;

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!file) { setError("Importez l’image ordinateur de la bannière."); return; }
    if (!mobileFile) { setError("Importez aussi l’image mobile de la bannière."); return; }
    const form = new FormData();
    form.append("starts_at", new Date(start).toISOString()); form.append("ends_at", new Date(end).toISOString());
    form.append("focus_x", String(fx / 100)); form.append("focus_y", String(fy / 100));
    setBusy(true); setError(""); setMessage("");
    try {
      const [desktopUpload, mobileUpload] = await Promise.all([prepareBannerImage(file, 10, 2400), prepareBannerImage(mobileFile, 3, 1500)]);
      if (desktopUpload.size + mobileUpload.size > UPLOAD_BUDGET_BYTES) {
        setError("Les images animées sont envoyées telles quelles : les deux réunies doivent faire 4 Mo au plus. Allégez le GIF puis réessayez.");
        return;
      }
      form.append("image", desktopUpload);
      form.append("image_mobile", mobileUpload);
      const created = await apiUpload<Published>("/api/v1/advertising/admin/banners/", form);
      pick(null); pickMobile(null);
      await load();
      const together = created.overlaps > 0 ? `${created.overlaps} autre${created.overlaps > 1 ? "s" : ""} bannière${created.overlaps > 1 ? "s sont" : " est"} programmée${created.overlaps > 1 ? "s" : ""} à la même période : elles défilent ensemble, toutes les 4 secondes (8 au plus).` : "";
      void outcome.success({ title: created.notice?.includes("image fixe") ? "Bannière publiée en image fixe" : "Bannière publiée", message: "Elle s’affichera sur l’accueil des espaces patient, professionnel, établissement et laboratoire, sur la période choisie.", note: [created.notice, together].filter(Boolean).join(" ") || undefined });
    } catch (caught) { void outcome.failure(caught, { title: "Bannière non publiée", fallback: "L’envoi n’a pas abouti : la connexion a été interrompue. Vos images sont conservées, vérifiez le réseau puis réessayez."}); }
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
        <div className="ad-formats__head" onKeyDown={(event) => { if (event.key === "Escape") setFormatsOpen(false); }}>
          <h2>Nouvelle bannière</h2>
          <button
            type="button" className="ad-info" title="Les formats à uploader" aria-label="Les formats à uploader"
            aria-expanded={formatsOpen} aria-controls="ad-formats" onClick={() => setFormatsOpen((open) => !open)}
          >i</button>
        </div>
        {formatsOpen && (
          <div id="ad-formats" className="ad-formats" role="region" aria-label="Les formats à uploader">
            <strong>Les formats à uploader</strong>
            <div className="ad-formats__scroll">
              <table>
                <thead><tr><th scope="col"><span className="sr-only">Critère</span></th><th scope="col">PC (dès 920 px)</th><th scope="col">Mobile (sous 920 px)</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Rapport</th><td>10:1</td><td>3:1</td></tr>
                  <tr><th scope="row">Image idéale</th><td>2400 × 240 px</td><td>750 × 250 px</td></tr>
                  <tr><th scope="row">Minimum conseillé</th><td>1600 × 160 px</td><td>600 × 200 px</td></tr>
                  <tr><th scope="row">GIF animé, minimum conseillé</th><td>800 × 80 px</td><td>450 × 150 px</td></tr>
                  <tr><th scope="row">Autres tailles</th><td colSpan={2}>Acceptées, recadrées automatiquement</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
        <p className="muted">Deux images à envoyer, de n’importe quelle taille : elles sont recadrées automatiquement en <strong>10:1</strong> pour l’ordinateur et en <strong>3:1</strong> pour le mobile.</p>
        {listing && !listing.ads_enabled && <p className="notice" role="note">La diffusion est <strong>éteinte</strong> sur ce serveur (réglage <code>ADS_ENABLED</code>). Vous pouvez préparer des bannières : elles ne s’afficheront qu’une fois la diffusion allumée par l’hébergeur.</p>}
        <form className="ad-form" onSubmit={publish}>
          <label
            className="ad-drop" data-dragging={dragging ? "true" : undefined} data-filled={file ? "true" : undefined}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}
          >
            <input ref={input} className="ad-drop__input" type="file" accept="image/*" onChange={(event) => pick(event.target.files?.[0] ?? null)} />
            <span className="ad-drop__icon" aria-hidden="true"><Icon name="folder" size={26} /></span>
            {file
              ? <span className="ad-drop__text"><strong>{file.name}</strong><small>{(file.size / 1024 / 1024).toFixed(2)} Mo · touchez ou déposez une autre image pour remplacer</small></span>
              : <span className="ad-drop__text"><strong>{dragging ? "Relâchez pour déposer l’image" : "Déposez l’image ordinateur ici ou touchez pour la choisir"}</strong><small>Ordinateur · 10:1 · 2400 × 240 px conseillé · toutes les images acceptées</small></span>}
          </label>
          {file && <button className="button small ad-drop__clear" type="button" onClick={() => pick(null)}>Retirer l’image</button>}
          <label
            className="ad-drop" data-dragging={mobileDragging ? "true" : undefined} data-filled={mobileFile ? "true" : undefined}
            onDragOver={(event) => { event.preventDefault(); setMobileDragging(true); }} onDragLeave={() => setMobileDragging(false)} onDrop={dropMobile}
          >
            <input ref={mobileInput} className="ad-drop__input" type="file" accept="image/*" onChange={(event) => pickMobile(event.target.files?.[0] ?? null)} />
            <span className="ad-drop__icon" aria-hidden="true"><Icon name="folder" size={26} /></span>
            {mobileFile
              ? <span className="ad-drop__text"><strong>{mobileFile.name}</strong><small>{(mobileFile.size / 1024 / 1024).toFixed(2)} Mo · touchez ou déposez une autre image pour remplacer</small></span>
              : <span className="ad-drop__text"><strong>{mobileDragging ? "Relâchez pour déposer l’image" : "Déposez l’image mobile ici ou touchez pour la choisir"}</strong><small>Mobile · 3:1 · 750 × 250 px conseillé · toutes les images acceptées</small></span>}
          </label>
          {mobileFile && <button className="button small ad-drop__clear" type="button" onClick={() => pickMobile(null)}>Retirer l’image mobile</button>}
          {isGif && <p className="muted">GIF animé : l’animation est conservée (convertie en WebP animé, 900 Ko au plus sur ordinateur et 450 Ko sur mobile). Conseillé : 2400 × 240 px sur ordinateur, 750 × 250 px sur mobile.</p>}
          {(preview || mobilePreview) && (
            <>
              {tooSmall && <p className="muted">Image ordinateur plus petite que conseillé ({minimum.w} × {minimum.h} px) : elle peut paraître floue. Vous pouvez la publier.</p>}
              {mobileTooSmall && <p className="muted">Image mobile plus petite que conseillé ({mobileMinimum.w} × {mobileMinimum.h} px) : elle peut paraître floue. Vous pouvez la publier.</p>}
              {mobileFile && !mobileRatioOk && <p className="notice">L’image mobile n’est pas en 3:1, elle sera recadrée au centre.</p>}
              {preview && !ratioOk && (
                <div className="stack">
                  <p className="notice">L’image ordinateur n’est pas en 10:1, elle sera recadrée. Réglez le cadrage.</p>
                  <label className="field">Cadrage horizontal<input type="range" min={0} max={100} value={fx} onChange={(event) => setFx(Number(event.target.value))} /></label>
                  <label className="field">Cadrage vertical<input type="range" min={0} max={100} value={fy} onChange={(event) => setFy(Number(event.target.value))} /></label>
                </div>
              )}
              <div className="ad-previews">
                {preview && <figure><div className="ad-frame ad-frame--desktop"><img src={preview} alt="" style={{ objectPosition: position }} onLoad={(event) => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} /></div><figcaption className="muted">Aperçu ordinateur</figcaption></figure>}
                {mobilePreview && <figure><div className="ad-frame ad-frame--mobile"><img src={mobilePreview} alt="" onLoad={(event) => setMobileNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} /></div><figcaption className="muted">Aperçu mobile</figcaption></figure>}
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
          <button className="button primary" type="submit" disabled={busy || !file || !mobileFile}>{busy ? "Publication…" : "Publier la bannière"}</button>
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
