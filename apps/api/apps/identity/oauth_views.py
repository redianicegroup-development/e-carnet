import json
import logging
import os
import secrets
import urllib.parse
import urllib.request
from django.conf import settings
from django.contrib.auth import get_user_model, login
from django.http import HttpResponseRedirect
from django.utils import timezone
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from joserfc import jwt
from joserfc.jwk import KeySet
from apps.audit.services import record_event
from .account_state import block_state, lift_expired_suspension, record_login
from .apple_claims import check_apple_claims
from .models import AccountContext, AccountProfile, AuthIdentity
from .temporary_password import has_pending_temporary_password, mark_temporary_login, temporary_password_expired
from .visitor_tracking import track_auth_response

logger = logging.getLogger(__name__)
User = get_user_model()
PROVIDERS = {
    "google": {"authorize": "https://accounts.google.com/o/oauth2/v2/auth", "token": "https://oauth2.googleapis.com/token", "userinfo": "https://openidconnect.googleapis.com/v1/userinfo", "scope": "openid email profile", "client_id": "GOOGLE_CLIENT_ID", "client_secret": "GOOGLE_CLIENT_SECRET"},
    "facebook": {"authorize": "https://www.facebook.com/v20.0/dialog/oauth", "token": "https://graph.facebook.com/v20.0/oauth/access_token", "userinfo": "https://graph.facebook.com/me?fields=id,email,first_name,last_name,picture", "scope": "email,public_profile", "client_id": "FACEBOOK_CLIENT_ID", "client_secret": "FACEBOOK_CLIENT_SECRET"},
    "apple": {"authorize": "https://appleid.apple.com/auth/authorize", "token": "https://appleid.apple.com/auth/token", "userinfo": None, "scope": "name email", "client_id": "APPLE_CLIENT_ID", "client_secret": "APPLE_CLIENT_SECRET"},
}

def callback_url(request, provider):
    return f"{settings.WEB_ORIGIN.rstrip('/')}/api/v1/identity/oauth/{provider}/callback/"

def provider_config(provider):
    config = PROVIDERS[provider]; client_id = os.environ.get(config["client_id"], ""); client_secret = os.environ.get(config["client_secret"], "")
    if not client_id or not client_secret: raise ValueError(f"OAuth {provider} n'est pas configuré dans cet environnement.")
    return config, client_id, client_secret

def http_json(url, data=None, headers=None):
    encoded = urllib.parse.urlencode(data or {}).encode("utf-8")
    request = urllib.request.Request(url, data=encoded if data is not None else None, headers=headers or {})
    with urllib.request.urlopen(request, timeout=15) as response: return json.loads(response.read().decode("utf-8"))

APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys"


def decode_apple_identity(id_token, keys):
    """Vérifie la signature du jeton d'identité Apple (RS256, clés publiques d'Apple) et ses dates, puis rend ses déclarations.

    joserfc ne contrôle que la signature au décodage ; les dates (exp, nbf) sont validées ici, l'émetteur, le destinataire et le nonce par `check_apple_claims`.
    Les algorithmes sont limités à RS256 : un jeton signé autrement (« none », HS256 avec une clé publique) est refusé."""
    token = jwt.decode(id_token, KeySet.import_key_set(keys), algorithms=["RS256"])
    jwt.JWTClaimsRegistry(leeway=30).validate(token.claims)
    return token.claims


def external_profile(provider, token_payload, client_id="", nonce=""):
    if provider == "apple":
        id_token = token_payload.get("id_token")
        if not id_token: raise ValueError("Apple n'a pas fourni d'identité vérifiable.")
        with urllib.request.urlopen(APPLE_KEYS_URL, timeout=10) as response: keys = json.loads(response.read().decode("utf-8"))
        claims = decode_apple_identity(id_token, keys)
        check_apple_claims(claims, client_id, nonce)  # émetteur, destinataire, nonce et expiration (audit A20) : la signature seule ne prouve pas que le jeton nous est destiné
        return {"id": claims["sub"], "email": (claims.get("email", "") or "").lower(), "email_verified": str(claims.get("email_verified", "")).lower() == "true", "name": "", "first_name": claims.get("given_name", ""), "last_name": claims.get("family_name", ""), "avatar": ""}
    data = http_json(PROVIDERS[provider]["userinfo"], headers={"Authorization": f"Bearer {token_payload['access_token']}"})
    if provider == "facebook":
        first_name, last_name = data.get("first_name", ""), data.get("last_name", "")
        name = " ".join(filter(None, [first_name, last_name])); avatar = ((data.get("picture") or {}).get("data") or {}).get("url", "")
    else:
        first_name, last_name = data.get("given_name", ""), data.get("family_name", "")
        name, avatar = data.get("name", ""), data.get("picture", "")
    # Seul Google garantit que l'adresse a été confirmée ; pour Facebook elle n'est pas fiable.
    verified = provider == "google" and str(data.get("email_verified", "")).lower() == "true"
    return {"id": str(data.get("sub") or data.get("id")), "email": (data.get("email") or "").lower(), "email_verified": verified, "name": name, "first_name": first_name, "last_name": last_name, "avatar": avatar}

def split_name(name):
    parts = (name or "Utilisateur").strip().split(); return (parts[0], " ".join(parts[1:]) or "")

def ui_redirect(provider, **params):
    query = urllib.parse.urlencode({"oauth": provider, **params})
    return HttpResponseRedirect(f"{settings.WEB_ORIGIN}/connexion?{query}")

PASSWORD_CHANGE_PATH = "/connexion/nouveau-mot-de-passe"
TEMPORARY_ACCESS_EXPIRED_MESSAGE = "L’accès temporaire de cet établissement a expiré. Demandez-en un nouveau à l’équipe Mon E‑Carnet."

def account_destination(user):
    # Accès ouvert par l'équipe et pas encore activé : la seule suite possible est le choix du mot de passe (le serveur ferme le reste de l'API).
    pending_profile = getattr(user, "account_profile", None)
    if pending_profile and pending_profile.must_change_password:
        return PASSWORD_CHANGE_PATH
    context = (
        user.account_contexts.filter(is_active=True).first()
        or user.account_contexts.filter(role="patient").first()
        or user.account_contexts.first()
    )
    if context is None:
        return "/patient"
    profile = getattr(user, "account_profile", None)
    if context.onboarding_completed and not (
        profile and profile.recovery_question and profile.recovery_answer_hash
    ):
        return "/onboarding/securite"
    if context.role == "patient":
        return "/patient" if context.onboarding_completed else "/onboarding/identite"
    if context.role == "professional":
        return "/professionnel" if context.onboarding_completed else "/professionnel/onboarding"
    return "/etablissement"

def is_establishment_only(user):
    """Compte dont le seul contexte est « établissement » : son e-mail est l'identité de la structure."""
    roles = set(user.account_contexts.values_list("role", flat=True))
    return roles == {"establishment"}

def pending_establishment_access(user):
    """Compte ouvert par l'équipe pour le responsable d'un établissement et pas encore activé (mot de passe temporaire en attente).
    Il peut être activé avec un compte Google qui porte la même adresse confirmée, sans saisir le mot de passe temporaire."""
    return is_establishment_only(user) and has_pending_temporary_password(user)

def pending_access_problem(user, profile):
    """Message de refus si cet accès en attente ne peut pas être activé par un compte externe, sinon None."""
    if not profile.get("email_verified"):
        return "Ce fournisseur n'a pas confirmé votre adresse e‑mail. Confirmez-la chez lui, puis réessayez, ou connectez-vous avec le mot de passe temporaire reçu."
    if (profile.get("email") or "").lower() != (user.email or "").lower():
        return "Cette adresse ne correspond pas à l’accès ouvert pour votre établissement."
    if temporary_password_expired(getattr(user, "account_profile", None)):
        return TEMPORARY_ACCESS_EXPIRED_MESSAGE
    return None

def settings_path(user):
    """Page de paramètres du rôle courant, où l'on atterrit après une liaison."""
    context = user.account_contexts.filter(is_active=True).first() or user.account_contexts.first()
    role = context.role if context else "patient"
    return {"establishment": "/etablissement/parametres", "professional": "/professionnel/parametres"}.get(role, "/patient/parametres")

def link_refusal(user, provider, status, message):
    """Liaison refusée : trace dans le journal, retour sur les paramètres (pas sur la page de connexion, l'utilisateur est connecté)."""
    record_event(event_type="oauth.link_refused", actor=user, actor_role="account", metadata={"action": "link_refused", "provider": provider, "status": status})
    query = urllib.parse.urlencode({"oauth": provider, "status": status, "message": message})
    return HttpResponseRedirect(f"{settings.WEB_ORIGIN}{settings_path(user)}?{query}")

def establishment_email_problem(user, provider, profile):
    """Pour un compte établissement, le compte externe doit porter la même adresse que le compte (et Google doit l'avoir confirmée).
    Renvoie (statut, message) si la liaison doit être refusée, sinon None."""
    if not is_establishment_only(user): return None
    if (profile.get("email") or "").lower() != (user.email or "").lower():
        return "email_mismatch", f"Ce compte {provider.capitalize()} n'utilise pas l'adresse de votre établissement ({user.email}). Choisissez le compte {provider.capitalize()} qui porte cette adresse."
    if not profile.get("email_verified"):
        return "email_unverified", f"{provider.capitalize()} n'a pas confirmé cette adresse e-mail. Confirmez-la chez {provider.capitalize()}, puis réessayez."
    return None

def oauth_success_redirect(destination):
    return HttpResponseRedirect(f"{settings.WEB_ORIGIN}{safe_next_path(destination, '/patient')}")

def safe_next_path(value, fallback):
    value = value or ""
    parsed = urllib.parse.urlsplit(value)
    if (
        value.startswith("/")
        and not value.startswith("//")
        and "\\" not in value
        and not any(ord(character) < 32 for character in value)
        and not parsed.scheme
        and not parsed.netloc
    ):
        return value
    return fallback

class OAuthStartView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, provider):
        if provider not in PROVIDERS: return Response({"success": False, "message": "Fournisseur OAuth inconnu."}, status=404)
        try: config, client_id, _secret = provider_config(provider)
        except ValueError as exc: return ui_redirect(provider, status="error", message=str(exc))
        state = secrets.token_urlsafe(32)
        request.session[f"oauth_state_{provider}"] = state
        request.session["oauth_link_user_id"] = (
            str(request.user.pk)
            if request.user.is_authenticated and request.GET.get("intent") != "login"
            else ""
        )
        request.session["oauth_next"] = request.GET.get("next", "")
        extra = {}
        if provider == "apple":
            nonce = secrets.token_urlsafe(24)  # Apple le recopie dans le jeton d'identité : un jeton rejoué ou émis pour une autre connexion est refusé
            request.session[f"oauth_nonce_{provider}"] = nonce
            extra = {"response_mode": "form_post", "nonce": nonce}
        query = urllib.parse.urlencode({"client_id": client_id, "redirect_uri": callback_url(request, provider), "response_type": "code", "scope": config["scope"], "state": state, **extra})
        return HttpResponseRedirect(f"{config['authorize']}?{query}")

class OAuthCallbackView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, provider): return self._complete(request, provider, request.GET)
    def post(self, request, provider): return self._complete(request, provider, request.POST)
    def _complete(self, request, provider, params):
        if provider not in PROVIDERS or not secrets.compare_digest(request.session.pop(f"oauth_state_{provider}", ""), params.get("state", "")):
            return ui_redirect(provider, status="error", message="Connexion OAuth invalide ou expirée.")
        nonce = request.session.pop(f"oauth_nonce_{provider}", "")
        stage = "configuration"
        try:
            config, client_id, client_secret = provider_config(provider)
            stage = "token_exchange"
            token = http_json(config["token"], {"code": params.get("code", ""), "client_id": client_id, "client_secret": client_secret, "redirect_uri": callback_url(request, provider), "grant_type": "authorization_code"})
            stage = "profile_verification"
            profile = external_profile(provider, token, client_id=client_id, nonce=nonce)
        except Exception:
            logger.exception("OAuth callback failed during %s (provider=%s)", stage, provider)
            return ui_redirect(provider, status="error", message="Impossible de vérifier cette identité OAuth.")
        stage = "identity_lookup"
        try:
            existing = AuthIdentity.objects.filter(provider=provider, provider_user_id=profile["id"]).select_related("user").first()
            link_user_id = request.session.pop("oauth_link_user_id", "")
            next_path = request.session.pop("oauth_next", "")
            if existing:
                if link_user_id and str(existing.user_id) != link_user_id: return ui_redirect(provider, status="conflict", message="Cette méthode est déjà liée à un autre compte.")
                stage = "existing_identity_login"
                user = existing.user
                if not user.is_active:
                    lift_expired_suspension(user)
                if not user.is_active:
                    # Compte suspendu par la personne ou désactivé par l'équipe : pas de session, et on dit pourquoi.
                    record_login(user, "blocked", "oauth")
                    return ui_redirect(provider, status="error", message=block_state(user)["message"])
                first_name, last_name = split_name(profile.get("name"))
                changed = []
                if not user.first_name and (profile.get("first_name") or first_name):
                    user.first_name = profile.get("first_name") or first_name; changed.append("first_name")
                if not user.last_name and (profile.get("last_name") or last_name):
                    user.last_name = profile.get("last_name") or last_name; changed.append("last_name")
                if changed: user.save(update_fields=changed)
                account_profile, _ = AccountProfile.objects.get_or_create(user=user)
                if temporary_password_expired(account_profile):
                    record_login(user, "failure", "oauth")
                    return ui_redirect(provider, status="error", message=TEMPORARY_ACCESS_EXPIRED_MESSAGE)
                if not account_profile.avatar_data and not account_profile.avatar_url and profile.get("avatar", "").startswith("https://"):
                    account_profile.avatar_url = profile["avatar"]
                    account_profile.save(update_fields=("avatar_url", "updated_at"))
                login(request, user); record_login(user, "success", "oauth"); existing.last_seen_at = timezone.now(); existing.save(update_fields=("last_seen_at",))
                mark_temporary_login(request, account_profile)  # accès encore en attente : cette connexion dispense du mot de passe temporaire (15 min)
                fallback = settings_path(existing.user) if link_user_id else account_destination(existing.user)
                destination = fallback if fallback in ("/onboarding/securite", PASSWORD_CHANGE_PATH) else safe_next_path(next_path, fallback)
                response = oauth_success_redirect(destination)
                return track_auth_response(request, response, "oauth_link" if link_user_id else "oauth_success")
            if link_user_id:
                stage = "linked_user_lookup"
                user = User.objects.filter(pk=link_user_id).first()
                if not user: return ui_redirect(provider, status="error", message="Session de liaison expirée.")
                if AuthIdentity.objects.filter(user=user, provider=provider).exists():
                    return ui_redirect(
                        provider,
                        status="conflict",
                        message=f"Une identité {provider.capitalize()} est déjà liée à votre compte. Déliez-la avant d'en associer une autre.",
                    )
                problem = establishment_email_problem(user, provider, profile)
                if problem: return link_refusal(user, provider, *problem)
                linked = True; claimed = False
            else:
                email = profile.get("email", "")
                stage = "email_lookup"
                matches = list(User.objects.filter(email__iexact=email)[:2]) if email else []
                user = matches[0] if matches else None
                claimed = False
                if user:
                    # Accès ouvert par l'équipe pour ce responsable et pas encore activé : l'adresse confirmée par le fournisseur vaut preuve,
                    # on rattache l'identité et on envoie la personne choisir son mot de passe (puis remplir sa fiche). Tout autre compte existant
                    # garde la règle d'avant : se connecter d'abord, lier ensuite dans Réglages.
                    if len(matches) == 1 and pending_establishment_access(user):
                        problem = pending_access_problem(user, profile)
                        if problem: return ui_redirect(provider, status="error", message=problem)
                        if not user.is_active: lift_expired_suspension(user)
                        if not user.is_active:
                            record_login(user, "blocked", "oauth")
                            return ui_redirect(provider, status="error", message=block_state(user)["message"])
                        stage = "pending_access_claim"
                        changed = []
                        if not user.first_name and profile.get("first_name"): user.first_name = profile["first_name"]; changed.append("first_name")
                        if not user.last_name and profile.get("last_name"): user.last_name = profile["last_name"]; changed.append("last_name")
                        if changed: user.save(update_fields=changed)
                        claimed = True; linked = False
                    else:
                        return ui_redirect(provider, status="conflict", message=f"Cette adresse e‑mail a déjà un compte Mon E‑Carnet. Connectez-vous avec votre mot de passe, puis liez {provider.capitalize()} dans Réglages › Sécurité et connexion.")
                else:
                    fallback_first, fallback_last = split_name(profile.get("name"))
                    first_name = profile.get("first_name") or fallback_first
                    last_name = profile.get("last_name") or fallback_last
                    username = email or f"{provider}_{profile['id']}"
                    stage = "account_creation"
                    user = User.objects.create_user(username=username, email=email, first_name=first_name, last_name=last_name)
                    avatar = profile.get("avatar", "")
                    AccountProfile.objects.create(user=user, avatar_url=avatar if avatar.startswith("https://") else "")
                    AccountContext.objects.create(user=user, role="patient", is_active=True)
                    linked = False
            stage = "identity_creation"
            AuthIdentity.objects.create(user=user, provider=provider, provider_user_id=profile["id"], email=profile.get("email", ""), display_name=profile.get("name", ""), avatar_url=profile.get("avatar", ""))
            if not getattr(user, "account_profile", None): AccountProfile.objects.create(user=user, avatar_url=profile.get("avatar", ""))
            stage = "session_login"
            login(request, user)
            record_login(user, "success", "oauth")
            if claimed: mark_temporary_login(request, getattr(user, "account_profile", None))  # la session Google dispense du mot de passe temporaire (15 min)
            stage = "audit_event"
            record_event(event_type="oauth.identity_linked" if (linked or claimed) else "oauth.account_created", actor=user, actor_role="account", metadata={"action": "linked" if (linked or claimed) else "created", "provider": provider, **({"status": "temporary_access"} if claimed else {})})
            if claimed:
                # Trace dans le journal de la structure : le responsable a activé son accès avec son compte externe.
                from apps.establishments.models import EstablishmentAdministrator
                admin = EstablishmentAdministrator.objects.filter(user=user, status="active").select_related("establishment").order_by("-started_at").first()
                if admin: record_event(event_type="establishment.administrator.external_login_claimed", actor=user, actor_role="establishment_administrator", establishment=admin.establishment, metadata={"action": "claimed", "status": "temporary_access", "provider": provider})
            fallback = settings_path(user) if linked else account_destination(user)
            destination = fallback if fallback in ("/onboarding/securite", PASSWORD_CHANGE_PATH) else safe_next_path(next_path, fallback)
            response = oauth_success_redirect(destination)
            return track_auth_response(request, response, "oauth_link" if linked else "oauth_success")
        except Exception:
            logger.exception("OAuth callback failed during %s (provider=%s)", stage, provider)
            raise


class OAuthProviderAvailabilityView(APIView):
    """Quels fournisseurs sont réellement configurés dans cet environnement (aucun secret n'est exposé)."""
    permission_classes = [AllowAny]
    def get(self, request):
        available = {}
        for name in PROVIDERS:
            try: provider_config(name); available[name] = True
            except ValueError: available[name] = False
        return Response({"success": True, "data": available})
