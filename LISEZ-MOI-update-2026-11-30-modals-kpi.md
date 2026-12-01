# Mise à jour du 30/11/2026 — modals succès/échec, informations personnelles, KPI

Zip différentiel : seuls les fichiers modifiés ou ajoutés, avec leur chemin d'origine (à dézipper à la racine du projet e-carnet-7).
Aucune dépendance ajoutée, aucune migration de base de données.

## Ce qui est fait
1. **`useOutcome()`** (`components/modal/OutcomeProvider.tsx`, monté dans `app/layout.tsx`) : modal succès/échec unique, en file d'attente.
   `outcome.success({title,message,note})`, `outcome.error(...)`, `outcome.failure(erreur, {title, fallback})` (affiche le message de l'API s'il existe).
   Branché sur : signature/cachet pro (paramètres, retrait, pendant la consultation), signer/rejeter/mettre en attente une consultation,
   cachet/signature/fiche/modèle d'ordonnance d'établissement, accès patient (accepter/refuser/prolonger/terminer, QR), santé déclarative,
   déclarations du carnet, et dans l'administration : pilote, bannières, facturation, comptes, établissements, incidents.
   En inscription (onboarding) seul l'échec ouvre un modal : la page avance déjà toute seule.
2. **Attestation des déclarations** : le patient ne voit que les établissements où il a déjà été consulté (tri par nombre de consultations),
   le serveur refuse les autres. Le minimum est réglable : variable d'environnement `ATTESTATION_MIN_CONSULTATIONS` (1 par défaut ; mettre 2 pour « plusieurs »).
   Notifications aux administrateurs de l'établissement : « Le patient X a demandé l'attestation de ses déclarations » puis
   « Le professionnel Y a attesté les déclarations du patient X » (aucun contenu de santé ; le push est générique).
3. **Surveillance** : mêmes tuiles KPI que les accueils (API, base + latence, cache, stockage, incidents, en ligne depuis, comptes actifs 24 h,
   migrations en attente) et graphique de latence. Nouvelles mesures serveur dans `metrics` (agrégats, sans donnée personnelle).
4. **QR temporaire** (étape 2) : paragraphe reformulé, dans un « i ».
5. **Ce que je déclare** : plus aucun plier/déplier ; tuiles vers `/patient/carnet/{carte,declarations,documents,vaccins,rappels,suivi,rendez-vous,export}`.
   L'ancien lien `?ajouter=` redirige vers la bonne page.
6. **Carte virtuelle** : la grille laissait déborder le contenu (cause des chevauchements) ; la carte grandit maintenant avec son contenu,
   petite sur ordinateur (460 px max), textes plus lisibles sur mobile. Le PNG téléchargé n'est pas modifié.
7. **Mes informations personnelles** : patient = identité + santé déclarative fusionnées (un seul bouton) ; professionnel, laboratoire et
   établissement = prénom, nom, date de naissance, photo (`PersonalInformationSettings.tsx`). Date de naissance validée côté serveur (ni futur, ni avant 1900).
8. **Numéro d'ordre** retiré (paramètres, étape 3, dossier) ; le paragraphe est reformulé dans un « i ». Le champ reste facultatif côté serveur.
9. **Administration** : KPI (même composant que les accueils) dans chaque onglet : vue d'ensemble, pilotage, comptes (tuiles-filtres),
   établissements, facturation, bannières, audit, retours (visites, feedback, enquêtes).

## Vérifications faites
- Typecheck du front : 0 erreur. Tests du front : 599 réussis, 45 en échec = exactement les 45 qui échouaient déjà avant (images absentes de l'archive, etc.).
  9 tests qui vérifiaient l'ancien texte/l'ancienne structure ont été mis à jour ; 10 nouveaux dans `tests/modals-resultat-kpi-2026-11-30.test.mjs`.
- Serveur : `apps.patients`, `apps.attestations`, `apps.identity.test_admin_operations` : 100 tests OK. La suite serveur complète n'a pas été relancée.

## Pas vérifié / pas fait
- Aucun rendu dans un navigateur : carte virtuelle et nouvelles pages à regarder sur téléphone et ordinateur.
- Modals pas encore posés (restent en texte) : soins du patient (mesures, rappels, vaccins, documents, rendez-vous, pré-consultation, attestations, représentations,
  proches), actions pro (mesure, vaccin, plan de suivi, RDV, attester, modèle, examen, urgence), établissement (localisation, modèles de pré-consultation,
  code médecin, dossiers, urgences, abonnement, laboratoires, révocation), thème, comptes liés, récupération, mot de passe.
- 4 `window.confirm` natifs restent à remplacer par le modal de confirmation.
- L'historique de latence est propre à chaque processus serveur (cache local).
