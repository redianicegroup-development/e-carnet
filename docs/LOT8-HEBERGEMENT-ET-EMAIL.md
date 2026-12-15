# Lot 8 — Hébergement fiable et codes par e-mail

**Mon E-Carnet · 10/12/2026 · ce qui est prêt, ce qui attend votre budget**

Ce lot dépend d'abonnements payants (hébergement, base, e-mail). Je ne les souscris pas. Ce que j'ai pu faire sans eux est **prêt et dormant** : rien ne change en production tant que vous ne branchez pas. Le reste est **conçu par écrit**, avec les décisions déjà posées, pour que le codage prenne un jour le moment venu.

| Point | État | Ce qui est livré |
|---|---|---|
| 21 · A05 hébergement fiable | ◐ outil prêt, abonnement à prendre | Script d'exercice de restauration testé (9 tests), branché en CI ; marche à suivre ci-dessous |
| 22 · A03 code par e-mail à la récupération | ⏸ conception prête | Section C |
| 23 · A06 + A07 (c) vérification de l'adresse | ⏸ conception prête | Section C |
| 24 · A09 (a) TOTP du staff | ⏸ conception prête | Section D |
| 25 · A04 phase 2 Redis | ◐ code dormant prêt, 8 tests exécutés | Section B |

---

## A. Point 21 — A05 : un hébergement sur lequel on peut mettre de vraies données

### Ce qu'il faut obtenir (et ce que prouve chaque mesure)

| Exigence | Aujourd'hui | À obtenir | Où la lire ensuite |
|---|---|---|---|
| L'API ne s'endort pas | `plan: free` : mise en veille après inactivité, 512 Mo, aucun engagement de service | Une offre **toujours active** | Plus de « No open HTTP ports detected » au démarrage dans les journaux |
| L'API survit à la panne d'une instance | 1 instance | **2 instances au moins** | Tableau de bord Render : nombre d'instances ; relire dans la grille tarifaire quelle offre le permet |
| On peut remonter dans le temps | Restauration testée en local seulement, RPO jamais mesuré | Une base avec **restauration à un instant donné**, dont la fenêtre est connue | La fenêtre de restauration de votre offre Neon : c'est votre RPO réel |
| On sait combien de temps dure une reprise | Jamais mesuré | Un exercice de restauration **chronométré** | `restore_seconds` du rapport de l'exercice : c'est votre durée de reprise de départ |
| On est prévenu d'une panne | Aucune sonde indépendante | Une **supervision externe** avec alerte | Alerte reçue lors d'une panne simulée |
| La recette passe | `staging-gates-current.txt` : NO-GO, jamais vérifié | `verdict=GO` | `reports/staging-gates-*.txt` |

### Ordre conseillé

1. **Prendre l'offre API toujours active**, puis une deuxième instance. Vérifiez le prix dans la grille officielle avant de décider : je ne cite pas de tarif, ils changent.
2. **Choisir l'offre de base** selon sa fenêtre de restauration. Notez cette fenêtre dans `reports/` : c'est votre RPO.
3. **Faire l'exercice de restauration** (ci-dessous), puis le refaire chaque trimestre.
4. **Brancher la supervision externe** avec `ops/monitoring-external-check.sh` et `ops/monitoring-external-cron.example` (toutes les 5 minutes, depuis une machine ou un service d'uptime qui n'est pas chez l'hébergeur de l'API). Secret de webhook **dédié**, jamais le secret applicatif.
5. **Lancer la recette** : `bash ops/staging-gates.sh` sur une machine avec Docker. Le rapport actuel est NO-GO parce que Docker manquait là où il a tourné.
6. **Mesurer la charge** sur la recette (jamais en production, comptes synthétiques) : `k6 run … ops/loadtest/k6-ecarnet.js` ; objectif p95 sous 150 ms sur `notifications/pulse`.

### L'exercice de restauration (`ops/prod-restore-drill.sh`)

Il sauvegarde une base **source**, la restaure dans une base **cible vide et jetable**, compare le nombre de lignes de chaque table et chronomètre. Son rapport ne contient que des noms de tables et des nombres.

```bash
# Cible : une branche Neon créée pour l'occasion, ou un PostgreSQL local. JAMAIS la production.
export ECARNET_DRILL_SOURCE_URL='postgres://…'   # un rôle en lecture seule suffit
export ECARNET_DRILL_TARGET_URL='postgres://…'   # base vide
bash ops/prod-restore-drill.sh          # simulation : annonce ce qui sera fait
bash ops/prod-restore-drill.sh --yes    # exécution
```

Ce que le script refuse de faire : tourner sans les deux adresses, restaurer dans la même base que la source (même écrite autrement), restaurer dans une base qui contient déjà des tables, ou laisser la sauvegarde sur le disque (elle contient toutes les données ; elle est supprimée à la fin, même en cas d'échec).
Un nombre de lignes plus petit dans la cible est toléré (`WRITES_DURING_DUMP` : la base vivante a reçu des écritures pendant la sauvegarde) ; plus grand, ou une table absente, donne `verdict=FAIL`.

**Ce que l'exercice ne prouve pas** : la perte de données d'une vraie panne dépend de la fenêtre de sauvegarde de votre hébergeur, pas de cet exercice. Il prouve que **la sauvegarde se restaure** et **combien de temps cela prend**.

**Critère de réussite du point 21** : `verdict=GO` pour la recette, un rapport `restore-drill-*.txt` en `PASS` daté de moins de trois mois, la fenêtre de restauration de la base notée, une alerte externe reçue lors d'une panne simulée.

---

## B. Point 25 — A04 phase 2 : Redis pour les sessions et les compteurs

À ne faire que si, après le lot 7 (point 17), le p95 de `notifications/pulse` reste au-dessus de 150 ms. Le code est **déjà dans le projet et dormant** : tant que `ECARNET_REDIS_URL` n'est pas défini, le cache reste dans la base comme aujourd'hui.

**Ce que ça change quand vous l'activez**

- Les compteurs de limitation, le niveau de pilote et les verrous quittent la base.
- Les sessions passent en `cached_db` : lues dans Redis, **toujours écrites en base**. Un redémarrage de Redis déconnecte donc personne.
- Si Redis tombe, l'API continue (aucune erreur 500 sur la connexion) mais **les limites de débit cessent de compter** tant qu'il est arrêté. Un avertissement `Cache Redis indisponible` est écrit au plus une fois par minute dans les journaux : branchez-y votre alerte.

**Ce qui a été vérifié** : le choix du cache et la logique de panne (valeur par défaut rendue, une vraie erreur de programmation jamais avalée, un avertissement par minute) sont couverts par 8 tests exécutés pour de bon. La classe `FailSoftRedisCache` elle-même dépend de Django et de `redis`, absents de mon environnement : testez-la sur la recette en arrêtant Redis avant d'activer en production.

**Pour l'activer**

1. Créez un Redis (Render « Key Value » ou autre) et relevez son adresse en `rediss://` (chiffrée).
2. Ajoutez le paquet `redis` aux dépendances et **régénérez le verrouillage avec empreintes** (`make lock`, puis `python scripts/check-requirements-lock.py`). Je n'ai pas pu le faire : cela demande l'accès au réseau.
3. Définissez `ECARNET_REDIS_URL` sur Render. Sans le paquet, l'API **refuse de démarrer** avec un message clair : elle ne tourne jamais à moitié configurée.
4. Mesurez à nouveau le p95.

---

## C. Points 22 et 23 — codes par e-mail (A03, A06, A07 c)

### Ce qui change tout : Resend n'exige aucun nouveau code

Le projet envoie déjà ses e-mails avec la fonction `send_mail` de Django (notification de réinitialisation, notification de contact). Resend propose un relais SMTP : **brancher Resend = changer `EMAIL_HOST`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`**, rien dans le code (vérifiez les valeurs exactes dans la documentation Resend). Le codage des codes peut donc se faire et se tester **avant** d'avoir payé, avec le serveur de messagerie de test de Django, et rester éteint derrière un interrupteur `ECARNET_EMAIL_CODES_ENABLED=false`.

**Ce que vous devez faire côté Resend** : créer le compte, **vérifier un domaine d'envoi** (enregistrements DNS SPF et DKIM : sans eux les codes finissent en courrier indésirable), fixer `DEFAULT_FROM_EMAIL` sur ce domaine.

### Décisions déjà posées (à contredire si vous n'êtes pas d'accord)

| Question | Décision proposée |
|---|---|
| Forme du code | 6 chiffres, valable 10 minutes, **à usage unique** |
| Stockage | Haché (HMAC avec la clé secrète), dans le cache (aucune migration), avec compteur d'essais. Avec Redis qui tombe, la vérification **échoue** (jamais ne réussit). |
| Essais | 5 par code, puis le code est détruit |
| Envois | 3 par heure et par compte, plus la limite par adresse IP existante |
| Adresse inconnue | **Même réponse** que pour une adresse connue (« si ce compte existe, un code vient d'être envoyé »), même durée de calcul |
| Langue | Français, avec un message sans lien cliquable pour la récupération (un code à saisir résiste mieux au hameçonnage) |

### A03 — la récupération de mot de passe passe à deux étapes

Aujourd'hui : adresse + réponse à la question secrète, puis nouveau mot de passe. Demain : adresse + réponse (étape 1, inchangée), **puis un code envoyé à l'adresse du compte** (étape 2), puis nouveau mot de passe (étape 3). Sans accès à la boîte e-mail, la prise de contrôle devient impossible même avec la réponse. Changements : une route `recovery/confirm/`, une étape de plus dans le formulaire de récupération, l'envoi du code. Le verrouillage progressif existant reste.

### A06 et A07 (c) — l'adresse est vérifiée à l'inscription

- L'inscription renvoie **toujours** « un e-mail vous a été envoyé ». Si l'adresse existe déjà, le propriétaire reçoit un message « quelqu'un a tenté de s'inscrire avec votre adresse » ; sinon, l'adresse reçoit un code de vérification.
- Le compte existe mais **n'a pas le droit d'accepter une invitation d'établissement ou de délégation** tant que l'adresse n'est pas vérifiée. Cela supprime les trois effets signalés : réserver l'adresse d'un tiers, lui envoyer des courriels non sollicités, bloquer sa connexion Google.
- La connexion Google compte comme vérifiée (Google atteste l'adresse).
- Changement de base : un champ `email_verified_at` (migration à écrire et à tester avec Django).

### Courriels à valider (brouillons)

> **Votre code de récupération Mon E-Carnet**
> Votre code est : 123456. Il est valable 10 minutes et ne sert qu'une fois. Si vous n'avez rien demandé, ignorez ce message : votre compte reste protégé.

> **Confirmez votre adresse Mon E-Carnet**
> Votre code de vérification est : 123456. Il est valable 10 minutes. Si vous n'avez pas créé de compte, ignorez ce message.

> **Quelqu'un a tenté de créer un compte avec votre adresse**
> Une inscription a été tentée avec cette adresse alors qu'un compte existe déjà. Si c'était vous, connectez-vous ou utilisez « Mot de passe oublié ». Sinon, vous n'avez rien à faire.

### Ordre de livraison à l'arrivée de Resend

1. Compte, domaine vérifié, variables SMTP. Un envoi de test.
2. A07 (c) + A06 (inscription) : la plus visible, la plus simple à tester.
3. A03 (récupération à deux étapes).
4. Le test dynamique sur la recette (section 7 du plan) avant d'allumer l'interrupteur en production.

---

## D. Point 24 — A09 (a) : TOTP obligatoire pour le staff

Votre décision : différé. Le TOTP **ne demande ni Resend ni SMS**, seulement une application d'authentification (Google Authenticator, Aegis, etc.) et un paquet de calcul des codes (`pyotp`, à ajouter aux dépendances avec ses empreintes : accès réseau nécessaire).

**Conception**

- Un appareil TOTP par compte staff : secret chiffré au repos, enregistré une fois par un QR affiché à l'activation, **10 codes de secours** à usage unique, montrés une seule fois.
- Connexion staff : mot de passe, **puis** code à 6 chiffres. 5 erreurs de code verrouillent 15 minutes (par compte, pas global).
- Console d'administration Django : même exigence (middleware sur le chemin d'administration).
- Portail d'exploitation : **comptes nominatifs** à la place du secret partagé, chacun avec son TOTP ; le secret unique disparaît.
- Procédure de perte de téléphone : un second superadmin réinitialise l'appareil, journalisé. Jamais de contournement par e-mail.
- Changements de base : un modèle d'appareil TOTP et ses codes de secours (migration).

**Ce que je ne ferai pas sans votre accord** : activer l'exigence pour un compte existant avant que son appareil soit enregistré, sous peine de l'enfermer dehors.

---

## E. Ce que je vous demande

1. Pour A05 : quelle offre pouvez-vous financer en premier (API toujours active, ou base avec restauration) ? Je ferai la liste de vérification correspondante.
2. Pour les codes e-mail : validez ou corrigez le tableau de décisions (section C) et les trois courriels.
3. Pour le TOTP : validez la conception (section D), notamment la procédure de perte de téléphone.
4. Dites-moi quand Resend est en place : je code alors les sections C et D (avec l'accès réseau pour les paquets et les tests Django exécutés), sur le principe « éteint par défaut ».
