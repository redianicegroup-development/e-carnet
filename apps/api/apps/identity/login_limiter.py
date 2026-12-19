"""Verrou de connexion par échecs (audit N4).

Avant : un compteur unique par adresse e-mail, qui comptait TOUTES les requêtes et ignorait l'adresse IP. N'importe quel tiers
qui connaît l'e-mail d'une personne pouvait donc l'empêcher de se connecter avec 8 requêtes par heure, et la personne elle-même
était bloquée après 9 connexions réussies.

Maintenant :
- seuls les ÉCHECS comptent, et un succès remet les compteurs à zéro ;
- verrou « dur » par couple (adresse e-mail, IP) : 8 échecs en 15 minutes. Un tiers qui échoue depuis son adresse ne gêne que lui-même ;
- plafond « souple » par adresse e-mail seule : 30 échecs en 1 heure, pour freiner une attaque répartie sur plusieurs IP. Il n'écarte
  que les appareils NON reconnus : un appareil qui s'est déjà connecté avec succès porte un cookie signé `ecarnet_device`.

Le cookie ne remplace jamais le mot de passe et ne desserre pas le verrou dur : le voler ne permet que d'échapper au plafond souple.
Le contrôle se fait avant la vérification du mot de passe et l'incrément après un échec, y compris pour une adresse sans compte,
afin de ne rien révéler sur l'existence d'un compte.

Réglage de repli : ECARNET_LOGIN_LIMITER=legacy rétablit l'ancien compteur sans redéployer le code.
"""
import hashlib
import logging
import re
import secrets
import time

from django.conf import settings
from django.core import signing
from django.core.cache import cache
from rest_framework.exceptions import Throttled
from rest_framework.throttling import BaseThrottle

logger = logging.getLogger(__name__)

DEVICE_COOKIE = "ecarnet_device"
DEVICE_AGE = 90 * 24 * 3600
_DEVICE_SALT = "ecarnet.login.device.v1"
_UNITS = {"s": 1, "m": 60, "h": 3600}
_DEFAULTS = {"ECARNET_RATE_LOGIN_FAIL_PAIR": (8, 15 * 60), "ECARNET_RATE_LOGIN_FAIL_EMAIL": (30, 3600)}


def limiter_enabled() -> bool:
    return str(getattr(settings, "ECARNET_LOGIN_LIMITER", "failures")).strip().lower() != "legacy"


def _limit(name: str) -> tuple[int, int]:
    """Lit « 8/15m », « 30/1h » ou « 5/30s » ; une valeur illisible retombe sur le défaut (et le dit dans les journaux)."""
    raw = str(getattr(settings, name, "") or "")
    match = re.fullmatch(r"\s*(\d+)\s*/\s*(\d+)\s*([smh])\s*", raw)
    if match and int(match.group(1)) > 0 and int(match.group(2)) > 0:
        return int(match.group(1)), int(match.group(2)) * _UNITS[match.group(3)]
    logger.warning("Réglage %s illisible (%r) : valeur par défaut utilisée.", name, raw)
    return _DEFAULTS[name]


def _email_digest(email: str) -> str:
    return hashlib.sha256(str(email).strip().lower().encode()).hexdigest()[:32]


def _client_ip(request) -> str:
    # Même lecture de l'adresse que la limitation DRF (réglage NUM_PROXIES : un client ne choisit pas son adresse).
    return BaseThrottle().get_ident(request)


def _pair_key(email: str, ip: str) -> str:
    return f"login_fail_pair:{_email_digest(email)}:{ip}"


def _email_key(email: str) -> str:
    return f"login_fail_email:{_email_digest(email)}"


def _read(key: str):
    record = cache.get(key)
    if isinstance(record, dict) and record.get("exp", 0) > time.time():
        return record
    return None


def _bump(key: str, window: int) -> None:
    """Fenêtre fixe ouverte au premier échec. L'expiration est réécrite explicitement : `incr` de certains moteurs
    de cache remet la durée par défaut, ce qui raccourcirait ou allongerait le verrou sans que personne le voie."""
    now = time.time()
    record = _read(key) or {"n": 0, "exp": now + window}
    record["n"] += 1
    cache.set(key, record, max(1, int(record["exp"] - now)))


def _blocked(key: str, maximum: int):
    record = _read(key)
    if record and record["n"] >= maximum:
        return max(1, int(record["exp"] - time.time()))
    return None


def _device_fingerprint(user) -> str:
    # Lié au hachage du mot de passe : changer de mot de passe (ou le réinitialiser) révoque les appareils reconnus.
    return hashlib.sha256(f"{user.pk}:{user.password}".encode()).hexdigest()[:16]


def _revocation_key(user_pk) -> str:
    return f"login_device_revoked:{user_pk}"


def device_is_recognised(request, user) -> bool:
    value = request.COOKIES.get(DEVICE_COOKIE)
    if not value or user is None:
        return False
    try:
        payload = signing.loads(value, salt=_DEVICE_SALT, max_age=DEVICE_AGE)
    except signing.BadSignature:
        return False
    if not isinstance(payload, dict) or str(payload.get("u")) != str(user.pk) or payload.get("h") != _device_fingerprint(user):
        return False
    revoked_at = cache.get(_revocation_key(user.pk))
    return not (revoked_at and int(payload.get("t", 0)) <= int(revoked_at))


def revoke_devices(user) -> None:
    """« Se déconnecter de tous les appareils » : les cookies d'appareil émis jusqu'ici ne comptent plus."""
    cache.set(_revocation_key(user.pk), int(time.time()), DEVICE_AGE)


def check(request, email: str, user=None) -> None:
    """Lève une 429 si le couple (adresse, IP) est verrouillé, ou si l'adresse l'est et que l'appareil n'est pas reconnu."""
    if not limiter_enabled():
        return
    pair_max, _ = _limit("ECARNET_RATE_LOGIN_FAIL_PAIR")
    wait = _blocked(_pair_key(email, _client_ip(request)), pair_max)
    if wait is None:
        email_max, _ = _limit("ECARNET_RATE_LOGIN_FAIL_EMAIL")
        wait = _blocked(_email_key(email), email_max)
        if wait is not None and device_is_recognised(request, user):
            wait = None
    if wait is not None:
        raise Throttled(wait=wait)


def record_failure(request, email: str) -> None:
    if not limiter_enabled():
        return
    _, pair_window = _limit("ECARNET_RATE_LOGIN_FAIL_PAIR")
    _, email_window = _limit("ECARNET_RATE_LOGIN_FAIL_EMAIL")
    _bump(_pair_key(email, _client_ip(request)), pair_window)
    _bump(_email_key(email), email_window)


def record_success(request, response, user, email: str) -> None:
    """Remet les compteurs à zéro et marque cet appareil comme reconnu pour cette personne."""
    if not limiter_enabled():
        return
    cache.delete_many([_pair_key(email, _client_ip(request)), _email_key(email)])
    value = signing.dumps({"u": str(user.pk), "t": int(time.time()), "n": secrets.token_hex(8), "h": _device_fingerprint(user)}, salt=_DEVICE_SALT)
    secure = not settings.DEBUG or request.is_secure()
    response.set_cookie(
        DEVICE_COOKIE, value, max_age=DEVICE_AGE, httponly=True, secure=secure,
        samesite="None" if secure else "Lax", path="/", domain=getattr(settings, "SESSION_COOKIE_DOMAIN", None) or None,
    )
