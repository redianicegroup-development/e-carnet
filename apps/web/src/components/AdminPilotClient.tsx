"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { apiGet, apiPatch } from "../infrastructure/api/client";
import { useConfirm } from "./modal/ConfirmProvider";
import { useOutcome } from "./modal/OutcomeProvider";
import { Icon } from "./ui/Icon";
import { KpiSection, KpiStat } from "./dashboard/SpaceKpis";
import "./admin-pilot.css";

/* Onglet « Pilotage » : le superadministrateur choisit le pilote de lancement et l'enregistre.
   On choisit d'abord (aperçu de ce qui s'ouvre ou se ferme), on enregistre ensuite : rien ne change tant que « Enregistrer » n'est pas confirmé.
   Le serveur ferme les fonctions tout de suite ; les écrans des comptes suivent à l'actualisation ou à la prochaine connexion. */

type Level = 1 | 2 | 3;
type LevelInfo = { level: Level; title: string; summary: string; open_count: number };
type FeatureRow = { key: string; label: string; spaces: string; level: Level; open: boolean; blocked_by_setting: boolean };
type PilotData = {
  level: Level;
  source: "console" | "default";
  default_level: Level;
  updated_at: string | null;
  updated_by: string | null;
  levels: LevelInfo[];
  features: FeatureRow[];
};

const dateTime = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const ENDPOINT = "/api/v1/identity/admin/pilot/";

function plural(count: number, word: string) { return `${count} ${word}${count > 1 ? "s" : ""}`; }

export function AdminPilotClient() {
  const confirm = useConfirm();
  const outcome = useOutcome();
  const [data, setData] = useState<PilotData | null>(null);
  const [choice, setChoice] = useState<Level | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const groupName = useId();

  useEffect(() => {
    let active = true;
    apiGet<PilotData>(ENDPOINT)
      .then((value) => { if (active) { setData(value); setChoice(value.level); } })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Le niveau de pilote n’a pas pu être chargé."); });
    return () => { active = false; };
  }, []);

  const selected: Level = choice ?? data?.level ?? 3;
  const changes = useMemo(() => {
    if (!data) return { opening: [] as FeatureRow[], closing: [] as FeatureRow[] };
    const opening = data.features.filter((feature) => !feature.open && selected >= feature.level && !feature.blocked_by_setting);
    const closing = data.features.filter((feature) => feature.open && selected < feature.level);
    return { opening, closing };
  }, [data, selected]);

  async function save() {
    if (!data || selected === data.level) return;
    const lower = selected < data.level;
    const ok = await confirm({
      title: `Passer au pilote ${selected} ?`,
      message: lower
        ? `${plural(changes.closing.length, "fonction")} ${changes.closing.length > 1 ? "seront cachées" : "sera cachée"} pour tous les comptes. Le serveur les ferme tout de suite ; les écrans suivent à l’actualisation ou à la prochaine connexion.`
        : `${plural(changes.opening.length, "fonction")} ${changes.opening.length > 1 ? "s’ouvriront" : "s’ouvrira"} pour tous les comptes, à l’actualisation ou à la prochaine connexion.`,
      note: "Rien n’est supprimé : les données d’une fonction cachée réapparaissent quand on remonte de niveau. Le changement est inscrit au journal d’audit.",
      confirmLabel: `Passer au pilote ${selected}`,
      tone: lower ? "danger" : "neutral",
    });
    if (!ok) return;
    setSaving(true);
    setMessage("");
    setError("");
    try {
      const value = await apiPatch<PilotData>(ENDPOINT, { level: selected });
      setData(value);
      setChoice(value.level);
      setMessage("");
      void outcome.success({ title: `Pilote ${value.level} enregistré`, message: `Le niveau en service est maintenant le pilote ${value.level}.`, note: "Les comptes le verront à l’actualisation de leur page ou à leur prochaine connexion." });
    } catch (reason) {
      void outcome.failure(reason, { title: "Niveau non enregistré", fallback: "Le niveau de pilote n’a pas pu être enregistré : l’ancien niveau reste en service. Réessayez dans un instant." });
    } finally {
      setSaving(false);
    }
  }

  if (error && !data) return <section className="card" role="alert"><p className="notice">{error}</p></section>;
  if (!data) return <section className="card" role="status"><p className="muted">Chargement du niveau de pilote…</p></section>;

  const dirty = selected !== data.level;
  const byLevel = ([2, 3] as Level[]).map((level) => ({ level, features: data.features.filter((feature) => feature.level === level) }));

  return (
    <div className="stack-lg pilot-admin">
      <KpiSection label="Indicateurs du pilotage">
        <KpiStat featured icon="sliders" label="Pilote en service" value={`Pilote ${data.level}`} wordy hint={data.source === "console" ? "Choisi depuis la console" : `Valeur de départ du serveur (${data.default_level})`} />
        <KpiStat icon="check" label="Fonctions ouvertes" value={data.features.filter((feature) => feature.open).length} hint={`sur ${data.features.length} fonctions pilotées`} />
        <KpiStat icon="lock" label="Fonctions cachées" value={data.features.filter((feature) => !feature.open).length} hint="Réapparaissent en montant de niveau" />
        <KpiStat icon="clock" label="Dernier changement" value={data.updated_at ? dateTime.format(new Date(data.updated_at)) : null} wordy hint={data.updated_by ? `par ${data.updated_by}` : "Aucun niveau enregistré ici"} />
      </KpiSection>
      <header className="card pilot-admin__head">
        <div>
          <span className="eyebrow">Pilotes de lancement</span>
          <h2>Niveau en service : <span className="pilot-admin__current">Pilote {data.level}</span></h2>
          <p className="muted">
            {data.source === "console" && data.updated_at
              ? <>Choisi {data.updated_by ? <>par <strong>{data.updated_by}</strong> </> : null}le {dateTime.format(new Date(data.updated_at))}.</>
              : <>Valeur de départ du serveur (réglage <code>ECARNET_PILOT_LEVEL</code> = {data.default_level}) : aucun niveau n’a encore été enregistré ici.</>}
          </p>
        </div>
      </header>

      <fieldset className="pilot-levels">
        <legend className="sr-only">Choisir le pilote</legend>
        {data.levels.map((info) => (
          <label key={info.level} className="pilot-level" data-checked={selected === info.level ? "true" : undefined} data-current={data.level === info.level ? "true" : undefined}>
            <input type="radio" name={groupName} value={info.level} checked={selected === info.level} onChange={() => setChoice(info.level)} disabled={saving} />
            <span className="pilot-level__top">
              <span className="pilot-level__number" aria-hidden="true">{info.level}</span>
              {data.level === info.level && <span className="pilot-level__badge">En service</span>}
            </span>
            <strong className="pilot-level__title">{info.title.replace(/^Pilote \d+ — /, "")}</strong>
            <span className="pilot-level__summary">{info.summary}</span>
            <span className="pilot-level__count">{info.level === 1 ? "La base : aucune fonction en plus" : `${plural(info.open_count, "fonction")} en plus de la base`}</span>
          </label>
        ))}
      </fieldset>

      <div className="card pilot-admin__save" aria-live="polite">
        {dirty ? (
          <p className="pilot-admin__diff">
            {changes.closing.length > 0 && <span><Icon name="eyeOff" size={16} /> {plural(changes.closing.length, "fonction")} {changes.closing.length > 1 ? "seront cachées" : "sera cachée"}</span>}
            {changes.opening.length > 0 && <span><Icon name="eye" size={16} /> {plural(changes.opening.length, "fonction")} {changes.opening.length > 1 ? "s’ouvriront" : "s’ouvrira"}</span>}
          </p>
        ) : <p className="muted">Choisissez un autre pilote pour voir ce qui changerait.</p>}
        <div className="actions">
          {dirty && <button type="button" className="button" onClick={() => setChoice(data.level)} disabled={saving}>Annuler</button>}
          <button type="button" className="button primary" onClick={() => void save()} disabled={!dirty || saving} aria-disabled={!dirty || saving}>{saving ? "Enregistrement…" : "Enregistrer"}</button>
        </div>
        {message && <p className="notice" role="status">{message}</p>}
        {error && <p className="notice" role="alert">{error}</p>}
      </div>

      {byLevel.map((group) => (
        <section key={group.level} className="card stack pilot-features" aria-labelledby={`pilot-features-${group.level}`}>
          <div className="section-heading"><div><span className="eyebrow">Pilote {group.level}</span><h3 id={`pilot-features-${group.level}`}>{group.level === 2 ? "Le suivi et la famille" : "Toute l’application"}</h3></div></div>
          <ul className="pilot-features__list">
            {group.features.map((feature) => {
              const willOpen = selected >= feature.level && !feature.blocked_by_setting;
              const state = feature.blocked_by_setting && selected >= feature.level ? "switch" : willOpen ? "open" : "closed";
              const change = dirty && willOpen !== feature.open ? (willOpen ? "opening" : "closing") : undefined;
              return (
                <li key={feature.key} className="pilot-feature" data-state={state} data-change={change}>
                  <span className="pilot-feature__body"><strong>{feature.label}</strong><small className="muted">{feature.spaces}</small></span>
                  <span className="pilot-feature__state">
                    {state === "open" && "Ouverte"}
                    {state === "closed" && "Cachée"}
                    {state === "switch" && "Fermée par le serveur"}
                    {change === "opening" && <em> · s’ouvrira</em>}
                    {change === "closing" && <em> · sera cachée</em>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="muted pilot-admin__foot">« Fermée par le serveur » : le pilote l’autorise, mais son interrupteur (variable d’environnement de l’API) est éteint. Il garde le dernier mot.</p>
    </div>
  );
}
