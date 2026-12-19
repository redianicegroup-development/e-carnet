import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  {
    // Audit : ces deux règles du compilateur React (eslint-plugin-react-hooks 7) signalent 15 endroits hérités
    // (chargement de données dans un effet, Date.now() pendant le rendu). Elles restent visibles en avertissement ;
    // les corriger écran par écran est un chantier à part, à ne pas mêler aux correctifs de sécurité.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);
