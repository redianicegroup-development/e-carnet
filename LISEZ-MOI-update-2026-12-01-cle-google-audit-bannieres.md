# Mise à jour 2026-12-01 — clé temporaire visible, Google pour le responsable, journal d'audit, aperçu des bannières

Après dézippage par-dessus le projet : `python manage.py migrate` (nouvelle migration `identity/0024`). Aucune variable d'environnement à ajouter.

## 1. Clé temporaire dans la fiche de chaque établissement (console admin)
- La fiche de la structure affiche « Clé temporaire » : **verte = non utilisée**, **grise = utilisée** (elle ne connecte plus), ambre = expirée. Masquée par défaut (Afficher / Masquer), boutons « Copier la clé » et « Copier le message à transmettre ».
- Stockage : copie **chiffrée** (Fernet, dérivée de `SECRET_KEY`) sur `AccountProfile.temporary_password_sealed`. Jamais en clair en base ni dans le journal. Effacée à la révocation. Conservée après activation pour l'afficher grise.
- Les comptes ouverts **avant** cette mise à jour n'ont pas de copie : la fiche indique « Clé non conservée » → bouton « Nouveau mot de passe » pour en générer une qui sera conservée. Une clé déjà remplacée par son titulaire ne peut pas être retrouvée.
- Les laboratoires internes ne conservent rien (`remember_key=False`) : leur mot de passe reste affiché une seule fois.
- La liste staff est renvoyée en `Cache-Control: no-store`.

## 2. Connexion Google du responsable
- Même adresse e‑mail **confirmée par Google** qu'un accès en attente → identité rattachée, session ouverte, redirection vers `/connexion/nouveau-mot-de-passe` (mot de passe + confirmation, sans retaper le temporaire pendant 15 min), puis la fiche à remplir.
- Refus (message clair, rien n'est rattaché) : adresse non confirmée, accès expiré ou révoqué. Tout autre compte existant garde l'ancienne règle (se connecter d'abord, lier ensuite dans Réglages).
- Journal de la structure : `establishment.administrator.external_login_claimed`.

## 3. Journal d'audit (mobile)
- Une carte aérée par événement : date, nom de l'événement en gros (coupé après `.` ou `_`, jamais au milieu d'un mot), puis une ligne « étiquette — valeur ». Les champs vides ne sont plus affichés.

## 4. Aperçu des bannières cassé
- Cause : l'aperçu lisait la route **publique** `/api/v1/advertising/banners/…`, fermée par le niveau de pilote (fonction « ads » ouverte seulement au pilote 3).
- Correctif : route d'aperçu réservée au superutilisateur `/api/v1/advertising/admin/banners/<id>/image/<variante>/`, indépendante du pilote. Repli « Aperçu indisponible » si l'image ne charge pas. La route patient ne change pas.

## Vérifications
- API : tests `advertising`, `test_temporary_key`, `test_pending_establishment_google`, `test_staff_onboarding_flow` verts. Suite complète : 3 échecs (`care.test_lab_results` ×2, `establishments.test_patient_records`) **déjà présents dans le zip d'origine**.
- Web : `tsc` propre, tests ajoutés verts. Échecs restants déjà présents dans le zip d'origine (les 2 erreurs ESLint de `AdminAuditJournal.tsx` aussi).
- `package-lock.json` est désynchronisé avec `package.json` (`leaflet` manque) : `npm ci` échoue, `npm install` passe. Non touché.
