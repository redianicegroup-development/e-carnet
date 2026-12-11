import logging
import time

from django.conf import settings
from django.contrib.auth import logout
from django.contrib.sessions.middleware import SessionMiddleware
from django.core.cache import cache
from django.http import HttpResponse, JsonResponse
from django.utils.cache import patch_vary_headers

LIMIT = 10
WINDOW_SECONDS = 15 * 60


def client_ip(request):
    """IP du client selon le nombre de proxys de confiance (même règle que DRF NUM_PROXIES)."""
    proxies = settings.REST_FRAMEWORK.get("NUM_PROXIES")
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
    if proxies and forwarded:
        addresses = [item.strip() for item in forwarded.split(",") if item.strip()]
        if addresses:
            return addresses[-min(proxies, len(addresses))]
    return request.META.get("REMOTE_ADDR", "unknown")


PROXY_CHAIN_LOGGER = logging.getLogger("ecarnet.proxy_chain")
PROXY_CHAIN_MAX_LINES = 30  # par processus : assez pour lire la chaîne, trop peu pour remplir les journaux


class ProxyChainDiagnosticMiddleware:
    """Audit A08 : permet de vérifier en dix minutes si `DRF_NUM_PROXIES` correspond au trajet réel (navigateur, Vercel, Render).

    Avec `ECARNET_LOG_PROXY_CHAIN=true`, écrit quelques lignes `hops=… trusted=… picked=…` : le nombre d'adresses dans
    `X-Forwarded-For`, le réglage actuel, et si l'adresse retenue est la dernière du chemin (donc probablement celle de
    Vercel, partagée par tous les visiteurs). Aucune adresse n'est écrite. Désactivé par défaut, sans effet sur la réponse."""

    def __init__(self, get_response):
        self.get_response = get_response
        self.lines = 0

    def __call__(self, request):
        if getattr(settings, "ECARNET_LOG_PROXY_CHAIN", False) and self.lines < PROXY_CHAIN_MAX_LINES and request.path.startswith("/api/") and not request.path.startswith("/api/v1/health/"):
            self.lines += 1
            forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
            hops = len([item for item in forwarded.split(",") if item.strip()])
            picked_is_last = hops > 0 and client_ip(request) == forwarded.split(",")[-1].strip()
            PROXY_CHAIN_LOGGER.warning("hops=%d trusted=%s picked=%s", hops, settings.REST_FRAMEWORK.get("NUM_PROXIES"), "last_hop" if picked_is_last else "earlier_hop")
        return self.get_response(request)


class AdminLoginThrottleMiddleware:
    """Limite les essais de connexion à la console d'administration Django (compte staff sans MFA en V1)."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.method == "POST" and request.path == f"/{settings.ADMIN_URL}login/":
            key = f"admin-login:{client_ip(request)}"
            if cache.add(key, 1, WINDOW_SECONDS):
                count = 1
            else:
                try:
                    count = cache.incr(key)
                except ValueError:
                    cache.set(key, 1, WINDOW_SECONDS)
                    count = 1
            if count > LIMIT:
                return HttpResponse("Trop de tentatives. Réessayez plus tard.", status=429, content_type="text/plain; charset=utf-8")
        return self.get_response(request)


# Chemins qui restent ouverts tant que le mot de passe temporaire n'a pas été changé : lire son compte (le front y lit le
# drapeau), changer le mot de passe, se déconnecter, et le strict nécessaire au chargement de la page.
PASSWORD_CHANGE_ALLOWED_PATHS = frozenset({
    "/api/v1/identity/me/",
    "/api/v1/identity/me/password/",
    "/api/v1/identity/me/theme/",
    "/api/v1/identity/logout/",
    "/api/v1/identity/analytics/visits/",
    "/api/v1/identity/analytics/clicks/",
    "/api/v1/csrf/",
})
PASSWORD_CHANGE_ALLOWED_PREFIXES = ("/api/v1/health/",)
PASSWORD_CHANGE_REQUIRED_MESSAGE = "Vous devez d’abord remplacer votre mot de passe temporaire."


class ForcePasswordChangeMiddleware:
    """Ferme l'API aux comptes dont le mot de passe est temporaire (`AccountProfile.must_change_password`).

    Le contrôle est côté serveur : cacher les écrans côté navigateur ne suffirait pas, un mot de passe temporaire transmis
    hors application ne doit donner accès à rien d'autre qu'au choix du mot de passe définitif."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path
        if path.startswith("/api/") and path not in PASSWORD_CHANGE_ALLOWED_PATHS and not path.startswith(PASSWORD_CHANGE_ALLOWED_PREFIXES):
            user = getattr(request, "user", None)
            if user is not None and user.is_authenticated and self._must_change(user):
                return JsonResponse(
                    {"success": False, "code": "password_change_required", "message": PASSWORD_CHANGE_REQUIRED_MESSAGE},
                    status=403,
                )
        return self.get_response(request)

    @staticmethod
    def _must_change(user) -> bool:
        from .models import AccountProfile  # import tardif : le middleware est chargé avant que les modèles soient prêts

        return AccountProfile.objects.filter(user=user, must_change_password=True).exists()


class ApiPrivateNoStoreMiddleware:
    """Aucune réponse de l'API n'est mise en cache par un navigateur ou un intermédiaire, sauf si la vue le décide elle-même.

    Les réponses dépendent de la session (dossier patient, consultations, équipe) : un cache partagé ne doit jamais pouvoir
    les resservir à un autre compte. Les vues qui fixent déjà `Cache-Control` (logo, photo en cache privé d'une heure) gardent le leur."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if request.path.startswith("/api/") and not response.has_header("Cache-Control"):
            response["Cache-Control"] = "private, no-store"
        return response


# Chemins qui ne comptent pas comme une activité de la personne : sondes, jeton CSRF, compteurs de visite, et les deux
# « pouls » de la cloche (patient et établissement). Le pouls de l'établissement manquait (audit N1) : il relançait l'horloge
# toutes les quelques secondes, donc un onglet professionnel resté ouvert ne se déconnectait jamais après inactivité.
IDLE_EXEMPT_PREFIXES = (
    "/api/v1/health/",
    "/api/v1/csrf/",
    "/api/v1/identity/analytics/",
    "/api/v1/patient/care/notifications/pulse/",
    "/api/v1/establishments/notifications/pulse/",
)
SESSION_LAST_SEEN_KEY = "last_seen_at"
IDLE_TIMEOUT_MESSAGE = "Votre session a expiré après une période d’inactivité. Reconnectez-vous."


class SessionMiddlewareSkippingPolls(SessionMiddleware):
    """Comme SessionMiddleware, sans réécrire la session en base pour un simple sondage (audit A04).

    `SESSION_SAVE_EVERY_REQUEST` (session glissante de 7 jours) réécrivait la session à chaque pouls de la cloche, soit des
    dizaines d'écritures par minute et par personne. Les chemins exemptés ne sont pas une activité : ils ne prolongent donc
    ni le délai d'inactivité ni la durée de la session, et ne l'écrivent que si elle a vraiment changé."""

    def process_response(self, request, response):
        session = getattr(request, "session", None)
        if session is not None and request.path.startswith(IDLE_EXEMPT_PREFIXES) and not session.modified:
            if session.accessed:
                patch_vary_headers(response, ("Cookie",))
            return response
        return super().process_response(request, response)


class PrivilegedIdleTimeoutMiddleware:
    """SEC-04 : déconnecte côté serveur, après une inactivité, les comptes qui ouvrent des dossiers de patients.

    Sont concernés le staff et les comptes ayant un contexte professionnel ou établissement actif. L'instant de la dernière
    requête est gardé dans la session pour tout le monde (un patient qui bascule en contexte professionnel n'est pas
    déconnecté à tort) ; la limite, elle, ne s'applique qu'aux comptes concernés. Au-delà, la session est fermée et l'API
    répond 401 `session_idle`. La requête qui ferme la session est la première après la pause : le contrôle se fait donc
    sans tâche de fond."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        limit = int(getattr(settings, "ECARNET_PRIVILEGED_IDLE_SECONDS", 0))
        path = request.path
        if limit > 0 and path.startswith("/api/") and not path.startswith(IDLE_EXEMPT_PREFIXES):
            user = getattr(request, "user", None)
            if user is not None and user.is_authenticated:
                now = int(time.time())
                last = request.session.get(SESSION_LAST_SEEN_KEY)
                if isinstance(last, int) and now - last > limit and self._is_privileged(user):
                    logout(request)
                    return JsonResponse({"success": False, "code": "session_idle", "message": IDLE_TIMEOUT_MESSAGE}, status=401)
                request.session[SESSION_LAST_SEEN_KEY] = now
        return self.get_response(request)

    @staticmethod
    def _is_privileged(user) -> bool:
        if user.is_staff or user.is_superuser:
            return True
        from .models import AccountContext  # import tardif : le middleware est chargé avant que les modèles soient prêts

        return AccountContext.objects.filter(user=user, is_active=True, role__in=("professional", "establishment")).exists()
