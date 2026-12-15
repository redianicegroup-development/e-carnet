"""Un cache indisponible ne doit pas faire tomber la connexion (audit A04, phase 2).

Si Redis s'arrête, une lecture ou une écriture de cache lève une erreur, et chaque route qui compte ses essais (connexion, récupération, portail
d'exploitation…) répondrait 500. Ici, une erreur de Redis devient « le cache ne répond pas » : la valeur par défaut est rendue et l'événement
est journalisé au plus une fois par minute. Contrepartie assumée : tant que Redis est arrêté, les limites de débit ne comptent plus
(elles « s'ouvrent »). Les sessions, elles, restent en base (cached_db) : personne n'est déconnecté.
"""
import functools
import logging
import time

logger = logging.getLogger("ecarnet.cache")
LOG_EVERY_SECONDS = 60
_last_logged = 0.0


def is_cache_outage(exc):
    """Erreur de la bibliothèque redis, ou panne réseau (connexion refusée, délai dépassé)."""
    return type(exc).__module__.split(".")[0] == "redis" or isinstance(exc, (ConnectionError, TimeoutError, OSError))


def log_outage(exc, now=None):
    global _last_logged
    moment = time.monotonic() if now is None else now
    if moment - _last_logged >= LOG_EVERY_SECONDS:
        _last_logged = moment
        logger.warning("Cache Redis indisponible (%s) : les limites de débit sont suspendues, les sessions restent en base.", type(exc).__name__)
        return True
    return False


def soft(default):
    """Décorateur : en cas de panne du cache, rend `default` (valeur, ou fonction qui reçoit les arguments)."""
    def decorate(method):
        @functools.wraps(method)
        def wrapper(self, *args, **kwargs):
            try:
                return method(self, *args, **kwargs)
            except Exception as exc:
                if not is_cache_outage(exc):
                    raise
                log_outage(exc)
                return default(*args, **kwargs) if callable(default) else default
        return wrapper
    return decorate
