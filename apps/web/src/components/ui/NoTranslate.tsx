import type { ReactNode } from "react";

/* Texte de santé qui ne doit pas partir vers Google Translate (audit A11, décision du 13/12/2026 : on garde la traduction dans l'espace patient
   et on marque les données de santé) : noms de médicaments, doses, diagnostics, valeurs mesurées, noms de documents, notes.
   Les libellés de l'application autour restent traduisibles. `notranslate` est la classe que Google reconnaît partout, `translate="no"` l'attribut HTML standard.
   Quand tout l'élément est une donnée, on pose `translate="no"` directement dessus (comme la carte d'urgence) au lieu d'ajouter ce span. */
export function NoTranslate({ children }: { children: ReactNode }) {
  return <span className="notranslate" translate="no">{children}</span>;
}
