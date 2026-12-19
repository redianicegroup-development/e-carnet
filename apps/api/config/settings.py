import os
import sys
import tempfile
from pathlib import Path
from django.core.exceptions import ImproperlyConfigured
import dj_database_url

BASE_DIR = Path(__file__).resolve().parent.parent
# Sûr par défaut : un hébergeur dont la variable manque ne doit jamais démarrer en mode debug.
DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY must be set when DEBUG is false.")
    SECRET_KEY = "dev-only-insecure-key-change-before-deploy"
ALLOWED_HOSTS = [host.strip() for host in os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,testserver").split(",") if host.strip()]

INSTALLED_APPS = [
    "django.contrib.admin", "django.contrib.auth", "django.contrib.contenttypes",
    "django.contrib.sessions", "django.contrib.messages", "django.contrib.staticfiles",
    "corsheaders", "rest_framework", "apps.identity", "apps.patients", "apps.care",
    "apps.establishments", "apps.professionals", "apps.audit", "apps.referrals", "apps.advertising", "apps.billing", "apps.attestations",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware", "whitenoise.middleware.WhiteNoiseMiddleware", "apps.identity.middleware.AdminLoginThrottleMiddleware", "apps.identity.middleware.ProxyChainDiagnosticMiddleware", "corsheaders.middleware.CorsMiddleware",
    "apps.identity.middleware.SessionMiddlewareSkippingPolls", "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware", "django.contrib.auth.middleware.AuthenticationMiddleware", "apps.identity.middleware.PrivilegedIdleTimeoutMiddleware",
    "apps.identity.middleware.ForcePasswordChangeMiddleware", "apps.identity.middleware.ApiPrivateNoStoreMiddleware", "apps.identity.pilot.PilotFeatureMiddleware", "apps.identity.idempotency.IdempotencyMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware", "django.middleware.clickjacking.XFrameOptionsMiddleware",
]
ROOT_URLCONF = "config.urls"
TEMPLATES = [{"BACKEND": "django.template.backends.django.DjangoTemplates", "DIRS": [], "APP_DIRS": True, "OPTIONS": {"context_processors": ["django.template.context_processors.request", "django.contrib.auth.context_processors.auth", "django.contrib.messages.context_processors.messages"]}}]
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"
DATABASE_URL = os.environ.get("DATABASE_URL")
DATABASES = {"default": dj_database_url.parse(DATABASE_URL, conn_max_age=60) if DATABASE_URL else {"ENGINE": "django.db.backends.sqlite3", "NAME": BASE_DIR / "db.sqlite3"}}
AUTH_PASSWORD_VALIDATORS = [{"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"}, {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"}, {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"}, {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"}]
PASSWORD_HASHERS = ["django.contrib.auth.hashers.Argon2PasswordHasher", "django.contrib.auth.hashers.PBKDF2PasswordHasher"]
LANGUAGE_CODE = "fr-fr"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True
STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_ROOT = Path(os.environ.get("DJANGO_MEDIA_ROOT", str(BASE_DIR / "private-media")))
MEDIA_URL = "/media/"  # Les documents ne sont jamais servis par cette URL ; téléchargement via endpoint authentifié.
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
REST_FRAMEWORK = {
    "EXCEPTION_HANDLER": "config.exception_handler.exception_handler",
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework.authentication.SessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    # DRF réserve ?format=… à la négociation de contenu : avec le seul rendu JSON, ?format=xlsx (export Excel du carnet, PAT-09) répondait 404
    # avant même d'atteindre la vue. L'export lit lui-même ce paramètre ; on désactive donc l'override global.
    "URL_FORMAT_OVERRIDE": None,
    # Limitation des tentatives (force brute sur mots de passe, codes, invitations, QR).
    "DEFAULT_THROTTLE_RATES": {
        "auth_login": os.environ.get("ECARNET_RATE_LOGIN", "20/hour"),
        "ops_login": os.environ.get("ECARNET_RATE_OPS_LOGIN", "6/hour"),
        "auth_login_email": os.environ.get("ECARNET_RATE_LOGIN_EMAIL", "8/hour"),
        "auth_register": os.environ.get("ECARNET_RATE_REGISTER", "10/hour"),
        "auth_recovery": os.environ.get("ECARNET_RATE_RECOVERY", "12/hour"),
        "auth_recovery_email": os.environ.get("ECARNET_RATE_RECOVERY_EMAIL", "8/hour"),
        "representation_changes": os.environ.get("ECARNET_RATE_REPRESENTATION", "20/hour"),
        "representation_transfer": os.environ.get("ECARNET_RATE_REPRESENTATION_TRANSFER", "5/hour"),
        "trusted_contact_changes": os.environ.get("ECARNET_RATE_TRUSTED_CONTACT", "10/hour"),
        "trusted_contact_accept": os.environ.get("ECARNET_RATE_TRUSTED_CONTACT_ACCEPT", "5/minute"),
        "referral_changes": os.environ.get("ECARNET_RATE_REFERRAL_CHANGES", "30/hour"),
        "referral_reads": os.environ.get("ECARNET_RATE_REFERRAL_READS", "60/hour"),
        "monitoring_webhook": os.environ.get("ECARNET_RATE_MONITOR_WEBHOOK", "600/hour"),
        "payment_webhook": os.environ.get("ECARNET_RATE_PAYMENT_WEBHOOK", "600/hour"),
        "code_redeem": os.environ.get("ECARNET_RATE_CODE", "10/hour"),
        "grant_request": os.environ.get("ECARNET_RATE_GRANT", "60/hour"),
        "appointment_give": os.environ.get("ECARNET_RATE_APPOINTMENT_GIVE", "60/hour"),
        "guest_lookup": os.environ.get("ECARNET_RATE_GUEST_LOOKUP", "30/hour"),
        "guest_start": os.environ.get("ECARNET_RATE_GUEST_START", "20/hour"),
        "break_glass_open": os.environ.get("ECARNET_RATE_BREAK_GLASS_OPEN", "6/hour"),
        "break_glass_review": os.environ.get("ECARNET_RATE_BREAK_GLASS_REVIEW", "60/hour"),
        "qr_create": os.environ.get("ECARNET_RATE_QR_CREATE", "30/hour"),
        "lab_qr": os.environ.get("ECARNET_RATE_LAB_QR", "120/hour"),
        "lab_deposit": os.environ.get("ECARNET_RATE_LAB_DEPOSIT", "60/hour"),
        "emergency_card_public": os.environ.get("ECARNET_RATE_EMERGENCY_CARD", "120/hour"),
        "visitor_analytics": os.environ.get("ECARNET_RATE_VISITOR", "1200/hour"),
        "visitor_clicks": os.environ.get("ECARNET_RATE_CLICKS", "2400/hour"),
        "visitor_feedback": os.environ.get("ECARNET_RATE_FEEDBACK", "5/hour"),
        "visitor_survey": os.environ.get("ECARNET_RATE_SURVEY", "5/hour"),
        "contact": os.environ.get("ECARNET_RATE_CONTACT", "5/hour"),
        "documents_upload": os.environ.get("ECARNET_RATE_DOCUMENTS_UPLOAD", "20/hour"),
        "establishment_record_open": os.environ.get("ECARNET_RATE_ESTABLISHMENT_RECORD_OPEN", "30/hour"),
        "push_subscription": os.environ.get("ECARNET_RATE_PUSH_SUBSCRIPTION", "30/hour"),
        "notification_changes": os.environ.get("ECARNET_RATE_NOTIFICATION_CHANGES", "120/hour"),
        "establishment_directory": os.environ.get("ECARNET_RATE_DIRECTORY", "60/hour"),
    },
    # Nombre de proxys de confiance devant l'API (Render, Vercel rewrite…). Mal réglé, l'IP client est falsifiable.
    "NUM_PROXIES": int(os.environ["DRF_NUM_PROXIES"]) if os.environ.get("DRF_NUM_PROXIES", "").isdigit() else (None if DEBUG else 1),
}
WEB_ORIGIN = os.environ.get("WEB_ORIGIN", "http://localhost:3000")
# Diagnostic temporaire de la chaîne de proxys (audit A08) : journalise le NOMBRE de sauts, jamais les adresses. À laisser « false » hors vérification.
ECARNET_LOG_PROXY_CHAIN = os.environ.get("ECARNET_LOG_PROXY_CHAIN", "false").strip().lower() == "true"
ECARNET_QR_TTL_SECONDS = int(os.environ.get("ECARNET_QR_TTL_SECONDS", "300"))
# Âge de la majorité civile pour les profils représentés (enfants) : 18 ans en Côte d'Ivoire (loi n° 2019-572 du 26 juin 2019, art. 1 :
# est mineure la personne qui n'a pas atteint 18 ans accomplis). Modifiable par variable d'environnement ; une valeur vide ou non numérique
# remet la création de profils représentés à l'arrêt (le serveur répond alors 503).
_legal_age = os.environ.get("ECARNET_REPRESENTATION_LEGAL_AGE", "18")
ECARNET_REPRESENTATION_LEGAL_AGE = int(_legal_age) if _legal_age.isdigit() else None
# Proches de confiance (délégation limitée à la fiche d'urgence, révocable, journalisée) : activés par défaut depuis le 15/11/2026.
# `ECARNET_TRUSTED_CONTACTS_ENABLED=false` les éteint sans toucher au code.
ECARNET_TRUSTED_CONTACTS_ENABLED = os.environ.get("ECARNET_TRUSTED_CONTACTS_ENABLED", "true").lower() == "true"
ECARNET_REFERRALS_ENABLED = os.environ.get("ECARNET_REFERRALS_ENABLED", "false").lower() == "true"
# Saisie des vaccins par le patient : FERMÉE par défaut depuis le 13/12/2026 (audit, lot 5). Les vaccinations seront saisies par les agents de
# vaccination ; leur parcours reste à définir (informations à recueillir auprès d'eux). Le patient continue de lire son carnet de vaccination
# et un professionnel de confirmer. Le bouton est caché côté écran par NEXT_PUBLIC_ECARNET_PATIENT_VACCINATION_ENTRY (même valeur).
ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED = os.environ.get("ECARNET_PATIENT_VACCINATION_ENTRY_ENABLED", "false").lower() == "true"
# ACS-13 — accès d'urgence « bris de glace » : lecture de la seule fiche d'urgence, sans consentement préalable, motivée, tracée,
# revue sous 72 h. DÉSACTIVÉ par défaut : aucune activation en production sans les trois décisions écrites (avis juridique,
# définition de l'urgence et de qui l'invoque, validation du comité). Voir docs/IMPLEMENTATION-ACS-13-BRIS-DE-GLACE.md.
ECARNET_BREAK_GLASS_ENABLED = os.environ.get("ECARNET_BREAK_GLASS_ENABLED", "false").lower() == "true"
# Durée de l'accès, en minutes : 60 au plus et non renouvelable. Cette valeur ne peut que RACCOURCIR la fenêtre.
ECARNET_BREAK_GLASS_DURATION_MINUTES = min(60, max(1, int(os.environ["ECARNET_BREAK_GLASS_DURATION_MINUTES"]))) if os.environ.get("ECARNET_BREAK_GLASS_DURATION_MINUTES", "").isdigit() else 60

# PRO-21 : consultation en attente de résultats + espace laboratoire. DÉSACTIVÉ par défaut ; données fictives uniquement tant que
# REAL_HEALTH_DATA_ALLOWED reste faux. Durée de vie du QR d'examen remis au patient (jours).
ECARNET_LAB_ENABLED = os.environ.get("ECARNET_LAB_ENABLED", "false").lower() == "true"
ECARNET_EXAM_QR_TTL_DAYS = int(os.environ.get("ECARNET_EXAM_QR_TTL_DAYS", "14")) if os.environ.get("ECARNET_EXAM_QR_TTL_DAYS", "14").isdigit() else 14
# Lecture du contenu clinique d'un dossier par l'administrateur d'établissement : DÉSACTIVÉE par défaut. À n'activer (=true) qu'après la base
# légale (A8) et la mise en place de l'écran d'ouverture (motif, minuteur, historique) : aujourd'hui l'accès n'existe que par l'API.
ECARNET_ESTABLISHMENT_ADMIN_CLINICAL_READ = os.environ.get("ECARNET_ESTABLISHMENT_ADMIN_CLINICAL_READ", "false").lower() == "true"
# Niveau de pilote (onglet « Pilotage » de la console) : 1 = la consultation, 2 = le suivi et la famille, 3 = toute l'application.
# Ce n'est que la valeur de départ : dès que le superadministrateur enregistre un niveau dans la console, c'est lui qui compte.
# Les interrupteurs ci-dessus gardent le dernier mot : une fonction n'apparaît que si le pilote l'ouvre ET que son interrupteur est allumé.
_pilot_level = os.environ.get("ECARNET_PILOT_LEVEL", "3").strip()
ECARNET_PILOT_LEVEL = int(_pilot_level) if _pilot_level in {"1", "2", "3"} else 3
# Mémoire du niveau dans chaque worker, en secondes (un changement est vu partout en moins de ce délai). 0 en test.
ECARNET_PILOT_CACHE_SECONDS = int(os.environ.get("ECARNET_PILOT_CACHE_SECONDS", "10")) if os.environ.get("ECARNET_PILOT_CACHE_SECONDS", "10").isdigit() else 10
# Durée optionnelle d'une ouverture de dossier, en minutes. 0 = jusqu'à la clôture du motif (ETA-09).
# Les valeurs positives peuvent imposer une expiration automatique; la logique métier plafonne à 240 minutes.
ECARNET_RECORD_OPENING_TTL_MINUTES = int(os.environ.get("ECARNET_RECORD_OPENING_TTL_MINUTES", "0") or 0)
# Portail de surveillance technique (/surveillance) : accès SÉPARÉ de la console d'administration, sans compte Mon E‑Carnet. Fermé par défaut :
# il ne s'ouvre que si au moins un identifiant (adresse e-mail) ET le secret (24 caractères minimum) sont posés ici.
# Plusieurs identifiants peuvent être séparés par des virgules. Voir identity/ops_portal.py.
ECARNET_OPS_PORTAL_ID = os.environ.get("ECARNET_OPS_PORTAL_ID", "").strip()
ECARNET_OPS_PORTAL_SECRET = os.environ.get("ECARNET_OPS_PORTAL_SECRET", "")
ECARNET_OPS_PORTAL_SESSION_SECONDS = int(os.environ.get("ECARNET_OPS_PORTAL_SESSION_SECONDS", "1800") or 1800)
ECARNET_MONITOR_WEBHOOK_SECRET = os.environ.get("ECARNET_MONITOR_WEBHOOK_SECRET", "")

# Diffusion des bannières sur les accueils des quatre espaces : activée par défaut, désactivation explicite avec ADS_ENABLED=false.
ADS_ENABLED = os.environ.get("ADS_ENABLED", "true").strip().lower() in {"1", "true", "yes", "on"}

# --- Web Push (VAPID) ---------------------------------------------------------------------------------------------
# Sans clés, le push est simplement désactivé : les notifications dans l'application restent la source de vérité.
# Générer une paire : voir docs/WEB-PUSH.md. La clé privée ne doit jamais quitter le serveur.
ECARNET_VAPID_PUBLIC_KEY = os.environ.get("ECARNET_VAPID_PUBLIC_KEY", "")
ECARNET_VAPID_PRIVATE_KEY = os.environ.get("ECARNET_VAPID_PRIVATE_KEY", "")
ECARNET_VAPID_SUBJECT = os.environ.get("ECARNET_VAPID_SUBJECT", "")  # ex. mailto:contact@votre-domaine
# Santé : par défaut, la notification affichée sur l'écran verrouillé ne contient ni nom de médicament ni dose.
ECARNET_PUSH_SHOW_DETAILS = os.environ.get("ECARNET_PUSH_SHOW_DETAILS", "").lower() in {"1", "true", "yes"}
# Durée pendant laquelle le service de push garde un message si l'appareil est éteint ou hors ligne (secondes).
ECARNET_PUSH_TTL_SECONDS = int(os.environ["ECARNET_PUSH_TTL_SECONDS"]) if os.environ.get("ECARNET_PUSH_TTL_SECONDS", "").isdigit() else 3600
# Anti-SSRF : le serveur n'appelle que les services de push connus (le navigateur fournit l'adresse, pas nous).
ECARNET_PUSH_ALLOWED_HOSTS = tuple(
    host.strip().lower()
    for host in os.environ.get(
        "ECARNET_PUSH_ALLOWED_HOSTS",
        "fcm.googleapis.com,android.googleapis.com,updates.push.services.mozilla.com,push.services.mozilla.com,web.push.apple.com,push.apple.com,notify.windows.com",
    ).split(",")
    if host.strip()
)
# Rappels de prise : fuseau dans lequel les horaires « HH:MM » saisis par les patients sont interprétés.
# TIME_ZONE reste UTC : seul send_due_reminders lit ce réglage.
ECARNET_REMINDER_TIMEZONE = os.environ.get("ECARNET_REMINDER_TIMEZONE", "Africa/Abidjan")
# Rattrapage : si une exécution du planificateur est manquée, les rappels dus depuis moins de N minutes partent encore.
ECARNET_REMINDER_CATCHUP_MINUTES = int(os.environ["ECARNET_REMINDER_CATCHUP_MINUTES"]) if os.environ.get("ECARNET_REMINDER_CATCHUP_MINUTES", "").isdigit() else 10
# Rappel de renouvellement : nombre de jours avant la fin d'un traitement (date de fin renseignée). 0 = désactivé (PAT-14).
ECARNET_REMINDER_RENEWAL_DAYS = int(os.environ["ECARNET_REMINDER_RENEWAL_DAYS"]) if os.environ.get("ECARNET_REMINDER_RENEWAL_DAYS", "").isdigit() else 3
# Écart maximal toléré entre l'horodatage signé d'un événement de monitoring et l'heure du serveur (anti-rejeu).
ECARNET_MONITOR_WEBHOOK_TOLERANCE_SECONDS = int(os.environ.get("ECARNET_MONITOR_WEBHOOK_TOLERANCE_SECONDS", "300"))
# Étiquette affichée dans la surveillance technique : local, staging, production… (vide : « debug » en local, « production » sinon).
ECARNET_ENVIRONMENT = os.environ.get("ECARNET_ENVIRONMENT", "").strip().lower()[:20]
CORS_ALLOWED_ORIGINS = [origin.strip() for origin in os.environ.get("CORS_ALLOWED_ORIGINS", WEB_ORIGIN).split(",") if origin.strip()]
CORS_ALLOW_CREDENTIALS = True
# SEC-05 : le web envoie Idempotency-Key sur ses écritures ; l'autoriser aussi pour les appels directs inter-origines.
from corsheaders.defaults import default_headers  # noqa: E402
CORS_ALLOW_HEADERS = (*default_headers, "idempotency-key")
CORS_EXPOSE_HEADERS = ["Idempotent-Replayed"]
CSRF_TRUSTED_ORIGINS = [origin.strip() for origin in os.environ.get("CSRF_TRUSTED_ORIGINS", ",".join(CORS_ALLOWED_ORIGINS)).split(",") if origin.strip()]
CSRF_COOKIE_HTTPONLY = False
SESSION_COOKIE_HTTPONLY = True
# En production, `None; Secure` reste nécessaire pour le callback OAuth Apple (POST cross-site).
# Avec app.<domaine> et api.<domaine>, les requêtes restent same-site : Safari/iOS accepte alors la session.
SESSION_COOKIE_SAMESITE = os.environ.get("SESSION_COOKIE_SAMESITE", "None" if not DEBUG else "Lax")
CSRF_COOKIE_SAMESITE = os.environ.get("CSRF_COOKIE_SAMESITE", "None" if not DEBUG else "Lax")
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
# Verrou de connexion (audit N4) : seuls les échecs comptent. « 8/15m » = 8 échecs en 15 minutes pour un même couple (adresse, IP) ;
# « 30/1h » = 30 échecs en 1 heure pour une même adresse, ignoré par les appareils déjà reconnus. « legacy » rétablit l'ancien compteur.
ECARNET_LOGIN_LIMITER = os.environ.get("ECARNET_LOGIN_LIMITER", "failures")
ECARNET_RATE_LOGIN_FAIL_PAIR = os.environ.get("ECARNET_RATE_LOGIN_FAIL_PAIR", "8/15m")
ECARNET_RATE_LOGIN_FAIL_EMAIL = os.environ.get("ECARNET_RATE_LOGIN_FAIL_EMAIL", "30/1h")
# SEC-04 : session glissante (renouvelée à chaque requête), 7 jours sans activité au lieu de 30. Les comptes professionnels,
# établissement et staff sont en plus déconnectés après ECARNET_PRIVILEGED_IDLE_SECONDS d'inactivité (0 = désactivé).
SESSION_COOKIE_AGE = int(os.environ.get("ECARNET_SESSION_AGE_SECONDS", str(60 * 60 * 24 * 7)))
ECARNET_PRIVILEGED_IDLE_SECONDS = int(os.environ.get("ECARNET_PRIVILEGED_IDLE_SECONDS", str(30 * 60)))
SESSION_EXPIRE_AT_BROWSER_CLOSE = False
SESSION_SAVE_EVERY_REQUEST = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
EMAIL_BACKEND = os.environ.get("EMAIL_BACKEND", "django.core.mail.backends.console.EmailBackend" if DEBUG else "django.core.mail.backends.smtp.EmailBackend")
EMAIL_HOST = os.environ.get("EMAIL_HOST", "localhost")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "25"))
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS", "false").lower() == "true"
EMAIL_USE_SSL = os.environ.get("EMAIL_USE_SSL", "false").lower() == "true"
EMAIL_TIMEOUT = float(os.environ.get("EMAIL_TIMEOUT", "10"))
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL", "no-reply@e-carnet.local")
# Destinataires (séparés par des virgules) prévenus d'un nouveau message de contact. Vide = aucune notification ; l'e-mail ne contient aucune donnée personnelle.
ECARNET_CONTACT_NOTIFY_TO = os.environ.get("ECARNET_CONTACT_NOTIFY_TO", "")
ECARNET_INVITATION_BASE_URL = os.environ.get("ECARNET_INVITATION_BASE_URL", f"{WEB_ORIGIN}/etablissement/activation")


# --- Durcissement production (actif dès que DJANGO_DEBUG n'est pas « true ») ---------------------------------------
# Laisser vide en production : cookie host-only sur api.<domaine>, suffisant pour les appels same-site
# depuis app.<domaine> et plus sûr qu'un cookie partagé avec tous les sous-domaines.
SESSION_COOKIE_DOMAIN = os.environ.get("SESSION_COOKIE_DOMAIN") or None
CSRF_COOKIE_DOMAIN = os.environ.get("CSRF_COOKIE_DOMAIN") or None
ADMIN_URL = (os.environ.get("DJANGO_ADMIN_PATH", "admin/").strip("/") + "/")
if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")  # l'hébergeur termine TLS et transmet l'en-tête
    SECURE_SSL_REDIRECT = os.environ.get("DJANGO_SSL_REDIRECT", "true").lower() == "true"
    SECURE_REDIRECT_EXEMPT = [r"^api/v1/health/"]  # sondes internes en HTTP simple
    # SEC-07 : un an par défaut. `includeSubDomains` reste à activer explicitement (DJANGO_HSTS_INCLUDE_SUBDOMAINS=true)
    # une fois tous les sous-domaines servis en HTTPS ; le préchargement (preload) est une décision à part.
    SECURE_HSTS_SECONDS = int(os.environ.get("DJANGO_HSTS_SECONDS", str(60 * 60 * 24 * 365)))
    SECURE_HSTS_PRELOAD = os.environ.get("DJANGO_HSTS_PRELOAD", "false").lower() == "true"
    SECURE_HSTS_INCLUDE_SUBDOMAINS = os.environ.get("DJANGO_HSTS_INCLUDE_SUBDOMAINS", "false").lower() == "true"
    SECURE_REFERRER_POLICY = "same-origin"

# Compteurs de limitation partagés entre workers : table de cache en base (créée par post_migrate).
RUNNING_TESTS = "test" in sys.argv
if RUNNING_TESTS:
    # Les tests téléversent de vrais fichiers : jamais dans private-media du dépôt, toujours dans un dossier temporaire.
    MEDIA_ROOT = Path(tempfile.gettempdir()) / "ecarnet-test-media"
    CACHES = {"default": {"BACKEND": "django.core.cache.backends.dummy.DummyCache"}}
    ECARNET_PILOT_CACHE_SECONDS = 0  # chaque test lit le niveau en base : aucun niveau ne reste d'un test à l'autre
elif DEBUG:
    CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "ecarnet-local"}}
else:
    # Base de données par défaut ; Redis seulement si ECARNET_REDIS_URL est défini (audit A04, phase 2 : voir config/cache_settings.py).
    from .cache_settings import production_cache

    CACHES, _redis_session_engine = production_cache(os.environ)
    if _redis_session_engine:
        SESSION_ENGINE = _redis_session_engine

# Journaux : sans cette configuration, Django n'écrit AUCUNE trace d'erreur quand DEBUG est faux (la seule sortie est la ligne d'accès de gunicorn :
# « POST … 500 4.39 »), et une erreur 500 en production reste inexplicable. Les erreurs de requête (avec leur trace complète) et tous les
# avertissements de l'application sortent sur la console, que l'hébergeur conserve. Rien de personnel n'y est écrit : seulement les traces.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(levelname)s %(name)s: %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"handlers": ["console"], "level": os.environ.get("ECARNET_LOG_LEVEL", "WARNING")},
    "loggers": {
        "django.request": {"handlers": ["console"], "level": "ERROR", "propagate": False},
        "django.security": {"handlers": ["console"], "level": "WARNING", "propagate": False},
    },
}
