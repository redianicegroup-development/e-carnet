"""Choix du cache et des sessions en production (audit A04, phase 2). Sans `ECARNET_REDIS_URL`, rien ne change : le cache reste dans la base.

Aujourd'hui les sessions et les compteurs de limitation vivent dans la base PostgreSQL distante : chaque lecture est un aller-retour réseau.
Avec Redis, le cache (compteurs, niveau de pilote, verrous) sort de la base, et les sessions passent en « cached_db » : lues dans Redis,
toujours écrites en base, donc elles survivent à un redémarrage de Redis. Ce module est pur (aucune dépendance) pour rester testable.
"""

DATABASE_CACHE = {"default": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "ecarnet_cache"}}
REDIS_BACKEND = "config.failsoft_cache.FailSoftRedisCache"
CACHED_DB_SESSIONS = "django.contrib.sessions.backends.cached_db"


class RedisConfigurationError(ValueError):
    """`ECARNET_REDIS_URL` est mal réglé : on préfère refuser de démarrer plutôt que tourner sans cache."""


def redis_package_available():
    try:
        import redis  # noqa: F401
    except ImportError:
        return False
    return True


def production_cache(env, redis_available=None):
    """Retourne (CACHES, SESSION_ENGINE) ; SESSION_ENGINE vaut None quand Redis n'est pas utilisé."""
    url = (env.get("ECARNET_REDIS_URL") or "").strip()
    if not url:
        return DATABASE_CACHE, None
    if not url.startswith(("redis://", "rediss://")):
        raise RedisConfigurationError("ECARNET_REDIS_URL doit commencer par redis:// ou rediss:// (connexion chiffrée).")
    available = redis_package_available() if redis_available is None else redis_available
    if not available:
        raise RedisConfigurationError(
            "ECARNET_REDIS_URL est défini mais le paquet « redis » n'est pas installé : ajoutez-le aux dépendances et régénérez le verrouillage avec empreintes."
        )
    caches = {
        "default": {
            "BACKEND": REDIS_BACKEND,
            "LOCATION": url,
            "KEY_PREFIX": "ecarnet",
            # Redis lent ou arrêté : on abandonne vite (et le cache « tombe en silence », voir failsoft_cache) plutôt que de bloquer des requêtes.
            "OPTIONS": {"socket_connect_timeout": 2, "socket_timeout": 2},
        }
    }
    return caches, CACHED_DB_SESSIONS
