"""Mot de passe temporaire à usage unique, remis par l'équipe Mon E‑Carnet (ex. responsable d'établissement).

Principe :
- le serveur génère un mot de passe aléatoire, le hache comme n'importe quel mot de passe et ne le conserve jamais en clair ;
  il est remis dans la réponse réservée au staff qui l'a émis, pour transmission hors application ;
- le compte porte `must_change_password` : tant que ce drapeau est levé, `ForcePasswordChangeMiddleware` ferme toute l'API
  sauf la lecture du compte, le changement de mot de passe et la déconnexion ;
- le mot de passe temporaire expire (`TEMPORARY_PASSWORD_TTL`) : passé ce délai, la connexion est refusée comme n'importe
  quel mauvais mot de passe, et l'équipe en émet un nouveau ;
- le changement le remplace (donc « usage unique ») et lève le drapeau ;
- l'équipe doit pouvoir retransmettre la clé en cas d'oubli : une copie chiffrée (Fernet, clé dérivée de SECRET_KEY) est gardée sur le profil,
  lue uniquement par la console staff, effacée à la révocation. Après l'activation elle reste, mais le mot de passe a été remplacé : elle ne
  fonctionne plus et sert seulement à afficher la clé « utilisée » (grise).
"""
import base64
import hashlib
import secrets
from datetime import datetime, timedelta

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings

from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone

from .models import AccountProfile

TEMPORARY_PASSWORD_TTL = timedelta(days=7)
# La personne qui vient de se connecter AVEC le mot de passe temporaire n'a pas à le retaper pour choisir le sien : la session porte
# l'heure de cette connexion, et le changement est accepté sans mot de passe actuel pendant cette fenêtre seulement.
TEMPORARY_SESSION_KEY = "temporary_login_at"
TEMPORARY_SESSION_WINDOW = timedelta(minutes=15)
# Sans caractères ambigus (0/O, 1/l/I) : le mot de passe se dicte au téléphone ou se recopie à la main.
_UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ"
_LOWER = "abcdefghijkmnopqrstuvwxyz"
_DIGITS = "23456789"
_ALPHABET = _UPPER + _LOWER + _DIGITS
GROUPS, GROUP_LENGTH = 4, 4  # « Xk7m-Qp2d-Vt9a-Hw4n » : 16 caractères aléatoires, lisibles par groupes


def _fernet() -> Fernet:
    digest = hashlib.sha256(f"ecarnet-temporary-password:{settings.SECRET_KEY}".encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def seal_temporary_password(password: str) -> str:
    return _fernet().encrypt(password.encode("utf-8")).decode("ascii")


def unseal_temporary_password(token: str) -> str:
    """Mot de passe en clair, ou chaîne vide si la copie est absente ou illisible (SECRET_KEY changée) : on n'affiche alors rien."""
    if not token:
        return ""
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return ""


def generate_temporary_password(user=None) -> str:
    """Mot de passe aléatoire conforme à la politique du site (majuscule, minuscule, chiffre, validateurs Django)."""
    for _ in range(50):
        candidate = "-".join("".join(secrets.choice(_ALPHABET) for _ in range(GROUP_LENGTH)) for _ in range(GROUPS))
        if not (any(c in _UPPER for c in candidate) and any(c in _LOWER for c in candidate) and any(c in _DIGITS for c in candidate)):
            continue
        try:
            validate_password(candidate, user=user)
        except DjangoValidationError:
            continue
        return candidate
    raise RuntimeError("Impossible de générer un mot de passe temporaire conforme.")


def issue_temporary_password(user, *, remember: bool = True) -> tuple[str, datetime]:
    """Remplace le mot de passe du compte par un mot de passe temporaire et impose son changement à la prochaine connexion.

    Renvoie (mot de passe en clair, expiration). `remember=True` garde une copie chiffrée que la console staff peut relire (accès ouvert par
    l'équipe) ; `remember=False` ne conserve rien (le mot de passe n'est alors remis qu'une fois, à l'écran)."""
    password = generate_temporary_password(user)
    expires_at = timezone.now() + TEMPORARY_PASSWORD_TTL
    user.set_password(password)
    user.save(update_fields=["password"])
    profile, _ = AccountProfile.objects.get_or_create(user=user)
    profile.must_change_password = True
    profile.temporary_password_expires_at = expires_at
    profile.temporary_password_sealed = seal_temporary_password(password) if remember else ""
    profile.save(update_fields=["must_change_password", "temporary_password_expires_at", "temporary_password_sealed", "updated_at"])
    return password, expires_at


def disable_temporary_password(user) -> None:
    """Retire l'accès d'un compte qui n'a jamais été activé : le mot de passe temporaire ne fonctionne plus."""
    user.set_unusable_password()
    user.save(update_fields=["password"])
    AccountProfile.objects.filter(user=user).update(temporary_password_expires_at=timezone.now(), temporary_password_sealed="")


def has_pending_temporary_password(user) -> bool:
    """Le compte attend encore son premier changement de mot de passe."""
    return AccountProfile.objects.filter(user=user, must_change_password=True).exists()


def temporary_password_expired(profile) -> bool:
    return bool(profile and profile.must_change_password and profile.temporary_password_expires_at and profile.temporary_password_expires_at <= timezone.now())


def temporary_key_for_staff(profile) -> dict | None:
    """Clé temporaire telle que la console staff l'affiche : {status, value}.

    - `unused` (verte) : pas encore remplacée par son titulaire, valable jusqu'à l'expiration ;
    - `expired` : jamais utilisée mais périmée (l'équipe en émet une nouvelle) ;
    - `used` (grise) : le titulaire a choisi son mot de passe, la clé ne fonctionne plus (sa valeur n'est montrée que si elle a été gardée).
    `value` vaut None si aucune copie n'est conservée (accès ouvert avant cette fonction, ou compte rattaché sans clé). None si rien à montrer."""
    if profile is None:
        return None
    value = unseal_temporary_password(profile.temporary_password_sealed) or None
    if profile.must_change_password:
        if temporary_password_expired(profile):
            return {"status": "expired", "value": value}
        return {"status": "unused", "value": value}
    return {"status": "used", "value": value} if value else None


def mark_temporary_login(request, profile) -> None:
    """À appeler juste après `login()` : retient (ou oublie) que cette session s'est ouverte avec un mot de passe temporaire."""
    if profile and profile.must_change_password:
        request.session[TEMPORARY_SESSION_KEY] = timezone.now().timestamp()
    else:
        request.session.pop(TEMPORARY_SESSION_KEY, None)


def temporary_login_is_fresh(request, profile) -> bool:
    """La session s'est ouverte, il y a moins de 15 minutes, avec le mot de passe temporaire encore en attente de remplacement."""
    if not (profile and profile.must_change_password):
        return False
    started = request.session.get(TEMPORARY_SESSION_KEY)
    if not isinstance(started, (int, float)):
        return False
    return 0 <= timezone.now().timestamp() - started <= TEMPORARY_SESSION_WINDOW.total_seconds()
