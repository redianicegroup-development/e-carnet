"""Authentification par session qui répond 401 (et non 403) à un visiteur non connecté, sur les routes qui servent de sonde de session (audit A22)."""
from rest_framework.authentication import SessionAuthentication


class SessionAuthentication401(SessionAuthentication):
    """DRF répond 403 à un anonyme quand la première classe d'authentification n'envoie pas d'en-tête WWW-Authenticate. Ici elle en envoie un, donc 401.

    Réservé à `identity/me/` : le web l'appelle à chaque chargement, et deux codes différents pour « pas connecté » (401 sur le thème, 403 sur le compte)
    brouillaient la supervision. Le reste de l'API garde son comportement : le web accepte 401 comme 403 (lib/session.ts). Un échec CSRF reste un 403."""

    def authenticate_header(self, request):
        return "Session"
