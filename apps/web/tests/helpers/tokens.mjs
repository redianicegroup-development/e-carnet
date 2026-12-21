// Lecture des tokens du design system (packages/ui/src/styles/tokens.css) pour les tests qui vérifient des valeurs résolues.
import { readFileSync } from "node:fs";

export const tokensCss = readFileSync(new URL("../../../../packages/ui/src/styles/tokens.css", import.meta.url), "utf8");
/** Valeur brute d'un token (« --z-nav » → « 40 »), ou undefined. */
export const token = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(tokensCss)?.[1].trim();
/** Nombre derrière « 40 » ou « var(--z-nav) » (couches z-index). */
export const num = (value) => {
  const text = String(value).trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(text);
  return Number(ref ? token(ref[1]) : text);
};
