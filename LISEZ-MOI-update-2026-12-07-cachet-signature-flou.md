# Mise à jour 2026-12-07 — validation du cachet/signature et flou du menu de l'avatar

## Cachet et signature : « je finis de signer, je ne peux pas valider, aucun message »
Cause (reproduite dans Chromium, écran 390×844, tracé tactile) :
- Dans une modale de téléphone, le pad de signature s'ouvrait presque hors écran (y=676/844) et « Voir le résultat » tout en bas, invisible (y=954).
- Après « Utiliser cette signature », rien n'est envoyé : l'image est seulement mise en attente jusqu'à « Enregistrer » (bouton éloigné). Le seul indice était une ligne grise, donc ni succès ni erreur à l'écran.

Correctifs :
- `InkCapture.tsx` : à chaque étape (choix, caméra, tracé, aperçu) le panneau est ramené en haut de la zone visible.
- `ink-capture.css` : dans une modale, les boutons de l'étape restent collés en bas ; encart « ✓ prêt à enregistrer » bien visible.
- `ProfessionalCredentialsSettings.tsx` : l'aperçu choisi est ramené à l'écran après « Utiliser » ; « Enregistrer » reste collé en bas tant qu'un choix est en attente.
- `EstablishmentProfileEditor.tsx` : même chose pour « Enregistrer l'identité » (cachet/signature de la structure).

## Menu de l'avatar (dernier onglet de la barre basse)
- `AppSidebar.tsx` + `sidebar.css` : un voile flouté (`blur(6px)`) apparaît derrière le menu. Il est monté sur `<body>` sous la barre (z-index 39 < 40) : la barre et le menu restent nets. Se ferme au toucher du voile, à Échap ou au choix d'une entrée. Masqué ≥ 920 px.

## Test
`apps/web/tests/cachet-signature-validation-flou-2026-12-07.test.mjs` (4 tests). Suite complète : mêmes résultats qu'avant (600 réussis, 47 échecs déjà présents dans l'archive).
