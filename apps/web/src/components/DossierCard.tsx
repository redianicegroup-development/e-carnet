"use client";

import { useId, useState, type ReactNode } from "react";
import { AvatarBadge, displayName, type SpaceAccount } from "./shell/SpaceShell";
import { CollapsibleSection } from "./ui/CollapsibleSection";
import { Icon, type IconName } from "./ui/Icon";
import { SectionIntro } from "./ui/InfoTip";
import "./dossier-card.css";

export type DossierRow = { label: string; value: ReactNode; wide?: boolean };
export type DossierTile = { key: string; title: string; icon: IconName; hint?: string; content: ReactNode };

/** Lignes d'informations d'un dossier (libellé en gris, valeur en gras), deux colonnes sur grand écran. */
export function DossierRows({ rows }: { rows: DossierRow[] }) {
  return <dl className="dossier__list">
    {rows.map((row, index) => <div key={`${row.label}-${index}`} className={row.wide ? "dossier__wide" : undefined}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
  </dl>;
}

/** « Dossier médecin » et « Dossier patient » : même présentation. Un bloc d'en-tête (photo, nom en titre, métier si c'est un professionnel),
    puis tout ce qui a été déclaré, sous forme de rubriques (`sections`) ; `tiles` reste disponible pour des tuiles carrées pliables.
    `rows` : lignes d'information sous le nom ; `tiles` : les tuiles ; `children` : blocs sous l'en-tête, toujours visibles (message d'erreur, par exemple).
    Pliable (`collapsible`, par défaut) : l'en-tête est le bouton, et le dossier est TOUJOURS replié à l'ouverture de la page (l'état n'est pas mémorisé) ;
    on le déplie d'un appui sur l'en-tête. `note` (la mention « informations déclarées par vous… ») ne s'écrit plus sous le dossier : elle est dans le « i » du sur-titre. */
export function DossierCard({ account, eyebrow, titleId, role, rows, tiles, sections, note, actions, className = "", unified = false, collapsible = true, children }: {
  account: Pick<SpaceAccount, "first_name" | "last_name" | "email" | "avatar_url">;
  eyebrow: string;
  titleId: string;
  /** Métier (« Médecin · Cardiologie »), affiché sous le nom. */
  role?: string;
  rows?: DossierRow[];
  tiles?: DossierTile[];
  /** Rubriques ouvertes, l'une sous l'autre, une fois le dossier déplié : on lit tout d'un coup d'œil, sans rien déplier de plus. */
  sections?: DossierTile[];
  /** Mention affichée dans le « i » à côté du sur-titre. */
  note?: string;
  actions?: ReactNode;
  className?: string;
  /** Un seul bloc : les rubriques vivent dans la même carte que l'en-tête, séparées par un filet (accueils patient et médecin). */
  unified?: boolean;
  /** Dossier pliable, replié au chargement. `false` : toujours déplié. */
  collapsible?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const showBody = !collapsible || open;
  const name = displayName(account);
  return <div className={`dossier-group stack${unified ? " dossier-group--unified" : ""}`}>
    <section className={`card dossier ${collapsible ? "dossier--foldable " : ""}${className}`.trim()} aria-labelledby={titleId} data-open={collapsible ? String(open) : undefined}>
      <div className="dossier__head">
        <AvatarBadge account={account} size={unified ? 72 : 56} />
        <div>
          {note ? <SectionIntro eyebrow={eyebrow}>{note}</SectionIntro> : <span className="eyebrow">{eyebrow}</span>}
          {/* Le bouton est le titre : il couvre tout l'en-tête (voir dossier-card.css) ; le « i » reste cliquable par-dessus et n'est jamais DANS le bouton. */}
          <h2 id={titleId}>
            {collapsible
              ? <button type="button" className="dossier__toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)}>{name}<span className="sr-only"> : {eyebrow.toLowerCase()}, {open ? "replier" : "déplier"}</span></button>
              : name}
          </h2>
          {role && <p className="dossier__role"><Icon name="stethoscope" size={14} />{role}</p>}
        </div>
        {collapsible && <span className="dossier__chevron" aria-hidden="true"><Icon name="chevron" size={20} /></span>}
      </div>
      {children}
      {showBody && (
        <div className="dossier__panel" id={panelId}>
          {rows && rows.length > 0 && <DossierRows rows={rows} />}
          {unified && sections && sections.length > 0 && (
            <div className="dossier-inlines">
              {sections.map((section) => (
                <div className="dossier-inline" role="group" key={section.key} aria-labelledby={`${titleId}-${section.key}`}>
                  <div className="dossier-inline__head">
                    <span className="orb orb--sm" aria-hidden="true"><Icon name={section.icon} size={18} /></span>
                    <div><h3 id={`${titleId}-${section.key}`}>{section.title}</h3>{section.hint && <small className="muted">{section.hint}</small>}</div>
                  </div>
                  <div className="dossier-inline__body">{section.content}</div>
                </div>
              ))}
            </div>
          )}
          {actions && <div className="actions">{actions}</div>}
        </div>
      )}
    </section>
    {showBody && !unified && sections && sections.length > 0 && (
      <div className="dossier-sections">
        {sections.map((section) => (
          <section className="card dossier-section" key={section.key} aria-labelledby={`${titleId}-${section.key}`}>
            <div className="dossier-section__head">
              <span className="orb orb--sm" aria-hidden="true"><Icon name={section.icon} size={18} /></span>
              <div><h3 id={`${titleId}-${section.key}`}>{section.title}</h3>{section.hint && <small className="muted">{section.hint}</small>}</div>
            </div>
            <div className="dossier-section__body">{section.content}</div>
          </section>
        ))}
      </div>
    )}
    {showBody && tiles && tiles.length > 0 && (
      <div className="section-grid">
        {tiles.map((tile) => <CollapsibleSection key={tile.key} title={tile.title} icon={tile.icon} hint={tile.hint}>{tile.content}</CollapsibleSection>)}
      </div>
    )}
  </div>;
}
