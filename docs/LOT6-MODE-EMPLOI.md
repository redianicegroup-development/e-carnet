# Lot 6 — Mode d'emploi de la configuration

**Mon E-Carnet · 10/12/2026 · à faire par vous, environ une heure**

Je ne peux pas exécuter ces cinq points : ils se font dans vos comptes (Render, Neon, Cloudinary, Google, GitHub), que je ne vois pas. Ce document vous donne chaque étape et ce que vous devez constater pour savoir que c'est réussi. Quand vous avez fini, dites-moi les résultats (section 7) et je mets le suivi à jour.

**Règle d'or : aucun secret ne doit passer par ce chat, par un e-mail ou par un zip.** Collez les nouvelles valeurs directement dans Render, puis effacez l'écran.

---

## 0. Avant de commencer

1. Choisissez un moment calme : la rotation déconnecte tout le monde et invalide les QR d'urgence déjà imprimés (données fictives : acceptable).
2. Ouvrez dans des onglets : Render (service API), Neon, Cloudinary, Google (compte du mot de passe d'application et console OAuth), Vercel (projet web), GitHub (dépôt).
3. Dans un terminal, à la racine du projet, lancez `python scripts/generate-secrets.py`. Il affiche les nouvelles valeurs de ce que **vous** fabriquez. Il refuse d'écrire dans un fichier ou un journal. Gardez la fenêtre ouverte.
4. **Considérez l'ancienne archive `e-carnet.zip` comme publique** : supprimez-en toutes les copies (messagerie, cloud, disques partagés).

---

## 1. Point 11 — A01 : renouveler tous les secrets *(critique)*

Mettez **toutes** les nouvelles valeurs dans Render en une seule fois (Environment, puis un seul « Save »), pour ne provoquer qu'un redéploiement.

| Variable | D'où vient la nouvelle valeur | Remarque |
|---|---|---|
| `DJANGO_SECRET_KEY` | `generate-secrets.py` | Invalide les sessions, les jetons signés et les QR d'urgence imprimés. |
| `DATABASE_URL` | **Neon** : réinitialiser le mot de passe du rôle, copier la nouvelle chaîne de connexion | L'API ne joint plus la base tant que Render n'a pas la nouvelle chaîne : faites les deux dans la foulée. |
| `DJANGO_ADMIN_PASSWORD` | `generate-secrets.py` | **Piège** : si le superadmin existe déjà, changer cette variable ne change PAS son mot de passe (la commande d'amorçage ne touche pas un compte existant). Changez-le dans la console d'administration après connexion. |
| `ECARNET_OPS_PORTAL_ID`, `ECARNET_OPS_PORTAL_SECRET` | `generate-secrets.py` | Identifiant et secret du portail de surveillance : notez-les pour l'équipe. |
| `ECARNET_MONITOR_WEBHOOK_SECRET` | `generate-secrets.py` | Seulement s'il est défini. À redonner à l'outil de supervision. |
| `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | **Cloudinary** : regénérer la paire | Les documents existants restent lisibles. |
| `EMAIL_HOST_PASSWORD` | **Google** : révoquer l'ancien mot de passe d'application, en créer un | Une seule déclaration de la variable (elle était définie deux fois, une vide). |
| `GOOGLE_CLIENT_SECRET` | **Console Google** : réinitialiser le secret du client OAuth | |
| `ECARNET_VAPID_PRIVATE_KEY`, `ECARNET_VAPID_PUBLIC_KEY` | `python apps/api/scripts/generate-vapid-keys.py` | Les appareils devront se réabonner aux notifications. La clé publique est servie par l'API : rien à changer côté Vercel. |
| Clé **Resend** | Révoquer, **ne pas recréer** | Plus aucun code ne l'utilise depuis le lot 4 (`contact.js` supprimé). Recréez-la le jour où vous branchez les codes OTP. |

**Vérifier**

- [ ] Les anciennes valeurs sont refusées (ancienne chaîne de base, ancien mot de passe d'application, ancienne paire Cloudinary).
- [ ] `https://<votre-api>/api/v1/health/ready/` répond « ready » après le redéploiement.
- [ ] Vous vous connectez au site, et à la console d'administration avec le nouveau mot de passe.
- [ ] Dans Vercel, aucune variable du projet web ne contient une ancienne valeur (l'API ne lui en donne aucune).
- [ ] Sur votre poste, `git log --all --full-history -- .env apps/api/.env apps/web/.env.production.local` ne renvoie rien (les fichiers n'ont jamais été commités). La CI lance aussi `gitleaks` sur l'historique.

---

## 2. Point 12 — A09 : chemin de la console d'administration

1. Dans Render, définissez `DJANGO_ADMIN_PATH` avec la valeur `gestion-…/` donnée par le script (notez-la dans votre gestionnaire de mots de passe).
2. Attendez le redéploiement.

**Vérifier**

- [ ] `https://<votre-api>/admin/` répond **404**.
- [ ] `https://<votre-api>/gestion-…/` affiche la connexion de la console.
- [ ] Dans les journaux de démarrage, l'avertissement `ecarnet.W001` n'apparaît plus.

---

## 3. Point 13 — A08 : savoir si le compteur par adresse IP est partagé

1. Dans Render, ajoutez `ECARNET_LOG_PROXY_CHAIN=true`, laissez redéployer.
2. Ouvrez le site par son adresse Vercel, depuis **deux réseaux différents** (Wi-Fi puis 4G) : accueil, connexion, deux ou trois pages.
3. Dans les journaux Render, cherchez `ecarnet.proxy_chain`. Chaque ligne indique le nombre de sauts, le réglage et si l'adresse retenue est la dernière du trajet. **Aucune adresse n'est écrite.**

| Vous lisez | Cela veut dire | Que faire |
|---|---|---|
| `hops=2 trusted=1 picked=last_hop` | Tous les visiteurs partagent l'adresse de Vercel : 20 connexions par heure pour **toute** la plateforme. | Définir `DRF_NUM_PROXIES=2`. |
| `hops=2 trusted=2 picked=earlier_hop` | Déjà correct. | Rien. |
| `hops=1 …` | Une seule adresse : le journal ne dit pas si c'est celle du visiteur ou celle de Vercel. | Faire le test ci-dessous. |

**Test de départage (sur la recette, ou à une heure creuse)** : depuis le réseau A, envoyez 21 connexions échouées avec une adresse e-mail différente à chaque fois, jusqu'à obtenir un 429. Depuis le réseau B (4G), envoyez **une** connexion échouée. Un 429 immédiat prouve que le compteur est partagé. Attention : si c'est le cas, ce test bloque la connexion de tout le monde pendant une heure.

4. **Remettez `ECARNET_LOG_PROXY_CHAIN=false`.**

**À savoir avant de passer à 2** : un appel direct à l'adresse `onrender.com` (sans passer par Vercel) pourrait alors falsifier son adresse IP. Les limites par adresse e-mail restent en place, donc la force brute contre un compte reste freinée.

**Vérifier**

- [ ] Après réglage, deux réseaux différents ont chacun leurs 20 essais par heure.
- [ ] `ECARNET_LOG_PROXY_CHAIN` est revenue à `false`.

---

## 4. Point 14 — A07 : effacer les anciennes questions de récupération libres

La récupération n'accepte plus qu'une liste fermée de trois questions. Les comptes créés avant ont parfois une question libre, qui trahit l'existence du compte.

1. **Prévenez les testeurs concernés** : à leur prochaine connexion, ils devront reconfigurer leur question.
2. Dans le Shell Render du service API (si votre offre le propose), lancez d'abord la **simulation** :
   `python manage.py reset_legacy_recovery_questions`
   Elle annonce « Simulation : N compte(s) ont une question libre » et ne modifie rien.
3. Si N est plausible, lancez : `python manage.py reset_legacy_recovery_questions --apply`

Si votre offre n'a pas de Shell, ne collez **jamais** l'adresse de la base de production sur un poste partagé : attendez l'offre payante, ou demandez-moi une autre voie.

**Vérifier**

- [ ] Une nouvelle simulation annonce 0 compte.

---

## 5. Point 15 — A14 : audit d'accessibilité des espaces connectés

Il faut une **recette** (une copie du site avec de fausses données) et trois **comptes de test** (un patient, un professionnel, un administrateur d'établissement). Jamais la production, jamais de vrais comptes.

1. Dans GitHub : Settings, puis Secrets and variables, puis Actions.
   - Onglet **Variables** : `A11Y_BASE_URL` = adresse de la recette.
   - Onglet **Secrets** : `A11Y_PATIENT`, `A11Y_PROFESSIONNEL`, `A11Y_ETABLISSEMENT`, chacun au format `courriel:mot de passe`.
2. Onglet Actions, workflow **« Accessibilité des espaces connectés »**, bouton Run workflow.
3. Téléchargez l'artefact `rapport-accessibilite-espaces` et ajoutez-le au dépôt sous `reports/wcag-2.2-aa-spaces.json`.

**Vérifier**

- [ ] Le workflow s'est exécuté (et non « ignoré » : un message indique qu'il manque un réglage).
- [ ] Le rapport couvre les trois espaces. Les violations éventuelles sont à me transmettre : ce sont de nouveaux constats.

---

## 6. Ordre conseillé

1. Générer les valeurs (section 0), puis faire les **points 11 et 12 ensemble** (un seul redéploiement).
2. Point 13 (mesure des proxys), puis remettre la variable à `false`.
3. Point 14 (questions de récupération), une fois les testeurs prévenus.
4. Point 15 (accessibilité) quand une recette est disponible : il peut attendre.

## 7. Ce que je vous demande en retour

Dites-moi simplement, point par point : **fait / pas fait**, et pour le point 13 la ligne lue (par exemple `hops=2 trusted=1 picked=last_hop`) et ce que vous avez décidé. Pour le point 14, le nombre de comptes annoncé par la simulation. Je mettrai `Reste_a_faire_e-carnet_2026-12-10.md` à jour et je pourrai alors passer au lot 7.
