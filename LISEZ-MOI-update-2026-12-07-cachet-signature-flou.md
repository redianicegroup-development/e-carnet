# Mise à jour 2026-12-07 — cachet/signature, flou du menu de l'avatar, bannière fixe

Ce zip est CUMULATIF : il contient aussi les correctifs de la première livraison du jour.

## 1. Signature : « ça reste comme ça, ni succès ni erreur »
Causes (reproduites dans Chromium, écran 390×844, tracé tactile) :
- Dans une modale de téléphone, le pad de signature s'ouvrait presque hors écran et « Voir le résultat » tout en bas, invisible.
- Après « Utiliser cette signature », rien n'est envoyé : l'image est mise en attente jusqu'à « Enregistrer » (bouton éloigné, simple ligne grise).
- Un fichier SVG était refusé (« Impossible de lire cette image ») : le navigateur ne le lit pas via `createImageBitmap`, et le serveur n'accepte que du vrai PNG.

Correctifs :
- `InkCapture.tsx` : le panneau est ramené en haut de la zone visible à chaque étape.
- `InkCapture.tsx` : import d'un **SVG** (signature ou cachet) converti en PNG transparent dans le navigateur (le fichier est chargé comme simple image : scripts et ressources externes ne s'exécutent pas ; 5 Mo max). Les erreurs de capture sont affichées en rouge.
- `ink-capture.css` : boutons de l'étape collés en bas de la modale ; encart « ✓ prêt à enregistrer ».
- `ProfessionalCredentialsSettings.tsx`, `EstablishmentProfileEditor.tsx` : après « Utiliser », l'aperçu revient à l'écran et « Enregistrer » reste collé en bas tant qu'un choix est en attente.

## 2. Menu de l'avatar (dernier onglet de la barre basse)
- `AppSidebar.tsx` + `sidebar.css` : voile flouté (`blur(6px)`) derrière le menu, sous la barre (z-index 39 < 40). Fermeture au toucher du voile, à Échap ou au choix d'une entrée. Masqué ≥ 920 px.

## 3. Bannière publicitaire fixe
- `SpaceBanner.tsx`, `ad-banner.css`, `lib/ad-banner.ts` : une seule bannière, montée par `SpaceShell` sous l'en-tête, fixée (sticky), visible d'un onglet à l'autre, avec une petite croix.
- Fermée, elle reste fermée sur tous les onglets et après un rechargement, et **revient à la prochaine connexion** (effacée à la déconnexion — `lib/logout.ts` — et quand la session est perdue).
- Jamais sur les pages de santé (carnet et carte d'urgence, consultations, QR d'accès, dossiers, urgences, dépôts de résultats) : liste dans `lib/ad-banner.ts`.
- Retirée des quatre accueils (`PatientHome`, `ProfessionalHome`, `EstablishmentConsole`, `LaboratoryHome`) pour ne pas être affichée deux fois. Une seule requête `/advertising/banner/` par session de la coquille.
- Le pilote « ads » et ADS_ENABLED côté serveur gouvernent toujours l'affichage.

## Tests
- Nouveaux : `cachet-signature-validation-flou-2026-12-07.test.mjs` (4) et `banniere-fixe-signature-svg-2026-12-07.test.mjs` (7).
- `pilote-2026-11-29.test.mjs` : le câblage de la publicité pointe désormais sur `SpaceShell`.
- Suite complète : 611 réussis ; les 47 échecs sont ceux déjà présents dans l'archive d'origine (aucun nouveau).
