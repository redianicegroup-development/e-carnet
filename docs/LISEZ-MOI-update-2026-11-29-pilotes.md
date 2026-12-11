# Mise à jour du 29/11/2026 — build Vercel corrigé et pilotes de lancement

Cette archive ne contient **que les fichiers modifiés ou ajoutés** (mêmes chemins que dans le projet). Copiez-les par-dessus votre dossier, sans rien supprimer.

## 1. Pourquoi `/surveillance` faisait 404

La page existe et son code est bon. La 404 vient du déploiement : le build Vercel du commit `86bbab4` **échoue**, donc Vercel continue de servir l'ancienne version, qui n'a pas cette page.

Le journal du build montre 3 fichiers introuvables, importés mais absents du dépôt :

- `components/ui/InfoTip.tsx` (le « i » d'explication et `SectionIntro`)
- `components/ui/info-tip.css`
- `components/ProfessionalGiveAppointment.tsx` (la fenêtre du bouton « RDV » de la consultation)

Un 4e blocage aurait suivi : `app/professionnel/consultations/page.tsx` passe une prop `tiles` que `ProfessionalConsultations` n'acceptait pas (erreur de types au build).

**J'ai recréé ces 3 fichiers, ajouté la route serveur du bouton « RDV » (`care/appointment_give.py`, avec ses tests) et fait accepter `tiles` à `ProfessionalConsultations`.**

> **À vérifier avant de copier :** ces fichiers existent sans doute déjà sur votre disque et n'ont jamais été ajoutés à Git. Lancez `git status` : s'ils apparaissent en « Untracked », **gardez les vôtres** (`git add -A`, commit, push) et ignorez les miens. Même chose pour `ProfessionalConsultations.tsx` : s'il est plus récent chez vous, ne l'écrasez pas, appliquez seulement les quelques lignes `pilotOpen(...)` ci-dessous, ou envoyez-le-moi.

Reste aussi à faire (déjà signalé) : `npm install` à la racine puis commit du `package-lock.json`, qui ne contient pas encore `leaflet`.

## 2. Les pilotes

| Pilote | Ce qui est ouvert |
|---|---|
| **1** | La consultation de bout en bout : carnet, pré-consultation, QR, consultation, ordonnance, sceau, historique des accès, médecins et dossiers de l'établissement |
| **2** | + vaccins, rendez-vous et agenda, carnets enfants, proches de confiance, carte d'urgence publique, rappels de médicaments, mesures et courbes, export, établissements proches, modèles de pré-consultation |
| **3** | + plans de suivi, attente des résultats et laboratoires, mode invité, adressages, transfert à la majorité, récapitulatif des accès, bris de glace, ouverture de dossier par l'administrateur, facturation, bannières |

### Comment on le règle

1. Déployez, puis lancez `python manage.py migrate` (migration `identity/0023_platformpilot`).
2. Connectez-vous à la console administrateur, ouvrez l'onglet **Pilotage**, choisissez le pilote, puis **Enregistrer** (une confirmation s'affiche, avec le nombre de fonctions qui s'ouvrent ou se cachent).
3. Seul le superadministrateur peut le faire. Chaque changement est inscrit au journal d'audit (`admin.pilot.level_changed`). L'admin Django affiche le niveau en lecture seule.

**Tant que personne n'a rien enregistré, le niveau est 3 : toute l'application reste ouverte, rien ne change.** Pour démarrer en pilote 1, enregistrez-le dans l'onglet. Vous pouvez aussi fixer la valeur de départ avec la variable `ECARNET_PILOT_LEVEL` (1, 2 ou 3) ; dès qu'un niveau est enregistré dans la console, c'est lui qui compte.

### Ce qui se passe quand on change de niveau

- **Le serveur ferme les fonctions lui-même**, au plus quelques secondes après l'enregistrement (`PilotFeatureMiddleware`). Une fonction fermée répond « 404 feature_locked » ; les listes lues en arrière-plan répondent vide, pour que les écrans ne cassent pas.
- **Les écrans suivent à l'actualisation de la page ou à la prochaine connexion** : `/me` envoie le niveau et la liste des fonctions ouvertes. Les onglets, tuiles, rubriques de Paramètres et indicateurs concernés disparaissent. Un lien direct vers une page fermée ramène à l'accueil de l'espace.
- **Vos interrupteurs actuels gardent le dernier mot** (laboratoire, adressages, bris de glace, proches de confiance, lecture clinique par l'administrateur). Une fonction n'est ouverte que si le pilote l'autorise **et** que son interrupteur est allumé ; l'onglet Pilotage l'indique (« Fermée par le serveur »).
- **Rien n'est supprimé** : en remontant le niveau, les données réapparaissent. Si un niveau baisse pendant qu'un profil enfant ou un proche de confiance est ouvert, la session revient au compte lui-même.
- **Jamais touchés par le pilote** : la console admin, l'espace staff, `/surveillance`, la connexion, l'onboarding, la landing et les pages publiques.

### Fichiers

- Serveur : `identity/pilot.py` (catalogue, niveau, verrou), `identity/admin_pilot.py` (API de l'onglet), `identity/models.py` + migration `0023`, `auth_views.py` (`/me`), `settings.py`, `care/pending_services.py` (le laboratoire dépend aussi du niveau), `patients/views.py` (profil actif).
- Écrans : `lib/pilot.ts`, `shell/usePilot.ts`, `shell/SpaceShell.tsx`, `AdminPilotClient.tsx` + `admin-pilot.css`, `app/admin/page.tsx` (9ᵉ onglet), puis les composants qui cachent leurs fonctions : `PatientCarnet`, `PatientHistory`, `PatientHome`, `PatientKpis`, `PatientConsultationFlow`, `AccountSettingsClient`, `PatientEmergencyCardSettingsClient`, `PatientRepresentationsSettingsClient`, `ProfessionalConsultations` (+ `ProfessionalConsultationTiles`), `ProfessionalToday`, `ProfessionalSettingsClient`, `EstablishmentConsole`, `EstablishmentDashboard`, `EstablishmentPatientRecords`, `EstablishmentSettingsClient`.
- Tests : `pilote-2026-11-29.test.mjs` (8 tests) et `identity/test_pilot.py`. Trois tests existants sont adaptés : `console-admin` (neuf onglets au lieu de huit), `mode-invite`, `professional-measurements`.

## 3. Ce que j'ai vérifié, et ce que je n'ai pas pu vérifier

- **Tests front : 574 réussis, 46 en échec, et ces 46 échouaient déjà dans votre archive d'origine** (images et fichiers `public/` absents de l'archive, par exemple). Mes changements n'en ajoutent aucun. Types vérifiés avec `tsc`, importations relatives toutes résolues.
- **Je n'ai pas pu lancer `next build` ni les tests Django** (pas de dépendances installées dans mon environnement). À lancer chez vous :
  `python manage.py test apps.identity.test_pilot apps.care.test_appointment_give`, puis `npm run build -w @ecarnet/web`.
- Les règles de fermeture du serveur ont été confrontées aux 232 routes de l'API : chacune correspond à une vraie route.

## 4. Pas traité

- La landing parle encore de vaccins, de proches et d'enfants. Je peux faire suivre ses sections au niveau du pilote pour qu'elle ne promette rien de caché.
- Les « attestations » (`/attestations/…`) ne sont rangées dans aucun pilote : elles restent ouvertes. Dites-moi dans quel niveau les mettre.
- Le bouton « RDV » (nouveau côté serveur) n'a pas encore été essayé de bout en bout avec un vrai compte.
