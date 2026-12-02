import base64
import binascii
import logging
import secrets
from datetime import timedelta
from io import BytesIO

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.db.models import Q
from django.http import Http404, HttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAdminUser, IsAuthenticated, AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from apps.identity.throttles import IpScopedThrottle

from apps.audit.models import AuditEvent
from apps.audit.services import record_event
from apps.cloudinary_storage import CLOUDINARY_CONFIGURED, upload as cloudinary_upload
from apps.identity.models import AccountContext
from apps.identity.temporary_password import disable_temporary_password, has_pending_temporary_password, issue_temporary_password, temporary_key_for_staff, temporary_password_expired
from .provisioning import AccountConflict, ProvisionedAccess, login_url, provision_administrator
from .join_code_crypto import purge_dead_codes, seal_code, unseal_code
from .geo import InvalidLocation
from .location import DIRECTORY_LIMIT, LOCATION_FIELDS, apply_location_update, directory_item, location_payload
from .revocations import clean_reason, notify_revoked
from .role_notifications import notify_establishment_admins, notify_laboratory_admins, notify_user
from .models import PROFILE_FIELDS, Establishment, EstablishmentAdminInvitation, EstablishmentAdministrator, EstablishmentJoinCode, EstablishmentMembership, EstablishmentNotification, PrescriptionTemplate, generate_internal_code
from .serializers import EstablishmentProfileSerializer, EstablishmentSerializer, MembershipSerializer, PrescriptionTemplateSerializer, logo_for

User = get_user_model()
logger = logging.getLogger(__name__)
MEMBERSHIP_AGREEMENT_VERSION = "2026-10-08-v1"
STAFF_LIST_LIMIT = 200
INVITATION_INVALID_MESSAGE = "Cette invitation est invalide, expirée ou déjà utilisée."


def payload(establishment):
    return EstablishmentSerializer(establishment).data


def active_administrator(user, establishment_id=None):
    query = EstablishmentAdministrator.objects.filter(user=user, status="active", establishment__status="active")
    if establishment_id:
        query = query.filter(establishment_id=establishment_id)
    return query.select_related("establishment").first()


def access_response_data(establishment, access):
    """Réponse réservée au staff, jamais mise en cache : le mot de passe temporaire y est remis en clair. Seule une copie chiffrée est conservée
    (relue par la grille staff, effacée à la révocation) ; la base ne contient jamais la valeur en clair."""
    data = {
        "email": access.user.email,
        "account_created": access.account_created,
        "must_change_password": access.temporary_password is not None,
        "login_url": login_url(),
        "expires_at": access.expires_at,
    }
    if access.temporary_password:
        data["temporary_password"] = access.temporary_password
    if establishment is not None:
        data["establishment"] = payload(establishment)
    return data


def secret_response(data, status=200):
    response = Response({"success": True, "data": data}, status=status)
    response["Cache-Control"] = "no-store"  # la réponse contient un secret : ni cache navigateur ni cache intermédiaire
    return response


ACCOUNT_CONFLICT_MESSAGES = {
    "account_exists": "Un compte Mon E‑Carnet existe déjà avec cette adresse. Pour lui donner l’accès à cette structure sans toucher à son mot de passe, confirmez le rattachement ; sinon, saisissez une autre adresse.",
    "ambiguous_account": "Plusieurs comptes portent cette adresse : impossible de choisir lequel rattacher.",
}


def account_conflict_response(conflict):
    return Response({"success": False, "code": conflict.code, "message": ACCOUNT_CONFLICT_MESSAGES.get(conflict.code, "Impossible d’ouvrir l’accès avec cette adresse.")}, status=409)


def mask_email(email):
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"


class EstablishmentListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        admin_ids = EstablishmentAdministrator.objects.filter(user=request.user, status="active").values("establishment_id")
        establishments = Establishment.objects.filter(id__in=admin_ids) | Establishment.objects.filter(
            memberships__professional__user=request.user
        )
        return Response({"success": True, "data": EstablishmentSerializer(establishments.distinct(), many=True).data})


class EstablishmentNotificationListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        admin_ids = EstablishmentAdministrator.objects.filter(
            user=request.user,
            status="active",
            establishment__status="active",
        ).values("establishment_id")
        items = EstablishmentNotification.objects.filter(
            recipient=request.user,
            establishment_id__in=admin_ids,
        ).order_by("-created_at")[:50]
        return Response({
            "success": True,
            "data": [
                {
                    "id": item.id,
                    "kind": item.kind,
                    "title": item.title,
                    "body": item.body,
                    "metadata": item.metadata,
                    "read_at": item.read_at,
                    "created_at": item.created_at,
                }
                for item in items
            ],
        })


class EstablishmentCatalogView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        items = Establishment.with_complete_profile().filter(status="active", is_laboratory=False).order_by("name").values("id", "name", "city")
        return Response({"success": True, "data": [{"id": str(item["id"]), "name": item["name"], "city": item["city"]} for item in items]})


class EstablishmentDirectoryView(APIView):
    """« Établissements partenaires » : structures qui ont confirmé leur position ET choisi d'apparaître dans la recherche.

    Réservée aux comptes connectés (tous espaces) et limitée en débit. La requête ne porte AUCUNE position : le serveur renvoie la liste
    complète des partenaires visibles et c'est l'appareil de la personne qui calcule les distances. Sa position n'arrive donc jamais ici,
    ni dans les journaux du serveur. Réponse minimale (avec le logo public, pour la carte) : voir `location.directory_item`."""
    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "establishment_directory"

    def get(self, request):
        rows = list(Establishment.listed_in_directory().order_by("city", "name").values("name", "establishment_type", "city", "address", "phone", "latitude", "longitude", "logo_url")[:DIRECTORY_LIMIT + 1])
        response = Response({"success": True, "data": {"items": [directory_item(row) for row in rows[:DIRECTORY_LIMIT]], "truncated": len(rows) > DIRECTORY_LIMIT}})
        response["Cache-Control"] = "private, no-store"  # une structure suspendue doit disparaître tout de suite
        return response


class EstablishmentCreateView(APIView):
    """Ancienne route publique neutralisée: une structure est créée par le staff."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        return Response(
            {"success": False, "message": "La création d’un établissement est réservée à l’équipe Mon E‑Carnet."},
            status=status.HTTP_403_FORBIDDEN,
        )


def active_administrator_record(establishment):
    """Administrateur actif lu dans l'historique préchargé (évite une requête par structure dans la liste du staff)."""
    return next((item for item in establishment.administrator_history.all() if item.status == "active"), None)


def administrator_summary(establishment):
    admin = active_administrator_record(establishment)
    if not admin:
        return None
    return {"name": f"{admin.user.first_name} {admin.user.last_name}".strip(), "email": admin.user.email}


def access_summary(establishment):
    """Où en est l'accès du responsable : temporary_password (jamais connecté), expired (mot de passe temporaire périmé), activated, revoked.

    `temporary_key` : la clé relue par l'équipe (console staff uniquement) — {status: unused|expired|used, value: str|None}, ou None
    (accès révoqué, ou aucune clé jamais émise pour ce compte)."""
    admin = active_administrator_record(establishment)
    if not admin:
        # Accès retiré (révoqué ou remplacé) : l'équipe garde l'adresse sous les yeux pour rouvrir un accès en un geste.
        last = next(iter(establishment.administrator_history.all()), None)
        return {"email": last.user.email, "state": "revoked", "expires_at": None, "temporary_key": None} if last else None
    profile = getattr(admin.user, "account_profile", None)
    key = temporary_key_for_staff(profile)
    if not (profile and profile.must_change_password):
        return {"email": admin.user.email, "state": "activated", "expires_at": None, "temporary_key": key}
    return {"email": admin.user.email, "state": "expired" if temporary_password_expired(profile) else "temporary_password", "expires_at": profile.temporary_password_expires_at, "temporary_key": key}


def establishment_stage(establishment, administrator):
    if not administrator or (access_summary(establishment) or {}).get("state") != "activated":
        return "awaiting_activation"
    return "ready" if establishment.is_profile_complete else "awaiting_profile"


class StaffEstablishmentCreateView(APIView):
    """Création par l'équipe Mon E‑Carnet : le nom vérifié et l'e‑mail du responsable suffisent. Le serveur crée le compte du
    responsable avec un mot de passe temporaire (révélé une seule fois ici, à transmettre hors application) ; c'est ensuite
    l'établissement qui renseigne sa fiche (type, ville, adresse, téléphone) dans son onboarding."""
    permission_classes = [IsAuthenticated, IsAdminUser]

    def get(self, request):
        queryset = Establishment.objects.filter(status__in=("active", "suspended")).prefetch_related("administrator_history__user__account_profile")
        total = queryset.count()
        items = []
        for establishment in queryset[:STAFF_LIST_LIMIT]:
            administrator = administrator_summary(establishment)
            items.append({
                "id": str(establishment.id),
                "name": establishment.name,
                "internal_code": establishment.internal_code,
                "status": establishment.status,
                "suspended_at": establishment.suspended_at,
                "suspension_reason": establishment.suspension_reason,
                "created_at": establishment.created_at,
                "profile_completed_at": establishment.profile_completed_at,
                # Mises à jour faites par l'établissement lui‑même : visibles de l'équipe, datées.
                "updated_at": establishment.updated_at,
                "name_updated_at": establishment.name_updated_at,
                "original_name": establishment.original_name,
                "logo": logo_for(establishment),
                "stage": establishment_stage(establishment, administrator),
                "administrator": administrator,
                "access": access_summary(establishment),
            })
        # La liste relit les clés temporaires (copie chiffrée, staff uniquement) : jamais de cache navigateur ni intermédiaire.
        return secret_response({"items": items, "total": total, "truncated": total > STAFF_LIST_LIMIT})

    @transaction.atomic
    def post(self, request):
        name = " ".join(str(request.data.get("name", "")).split())
        email = str(request.data.get("responsible_email", "")).strip().lower()
        first_name = str(request.data.get("responsible_first_name", "")).strip()[:120]
        last_name = str(request.data.get("responsible_last_name", "")).strip()[:120]
        if not name or len(name) > 180:
            return Response({"success": False, "message": "Le nom de l’établissement est requis (180 caractères maximum)."}, status=400)
        try:
            validate_email(email)
        except DjangoValidationError:
            return Response({"success": False, "message": "L’e‑mail du responsable est requis et doit être valide : c’est son identifiant de connexion."}, status=400)
        if request.data.get("verification_confirmed") is not True:
            return Response({"success": False, "message": "Confirmez que les pièces de la structure ont été vérifiées hors application avant de créer l’accès."}, status=400)
        duplicate = Establishment.objects.filter(name__iexact=name).exclude(status="rejected").first()
        if duplicate and request.data.get("allow_duplicate") is not True:
            return Response({
                "success": False,
                "code": "duplicate_name",
                "message": f"Un établissement nommé « {duplicate.name} » existe déjà (code {duplicate.internal_code or 'sans code'}).",
            }, status=409)
        try:
            # Point de sauvegarde : un conflit de compte ne doit laisser aucune structure orpheline.
            with transaction.atomic():
                establishment = Establishment.objects.create(
                    name=name, status="active", activated_at=timezone.now(), created_by=request.user, internal_code=generate_internal_code()
                )
                access = provision_administrator(
                    establishment=establishment, assigned_by=request.user, email=email, first_name=first_name, last_name=last_name,
                    use_existing_account=request.data.get("use_existing_account") is True,
                )
        except AccountConflict as conflict:
            return account_conflict_response(conflict)
        record_event(event_type="establishment.verified", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "verified", "status": "active"})
        return secret_response(access_response_data(establishment, access), status=201)


class StartupEstablishmentQueueView(APIView):
    permission_classes = [IsAuthenticated, IsAdminUser]

    def get(self, request):
        items = Establishment.objects.filter(status="pending")
        return Response({"success": True, "data": EstablishmentSerializer(items, many=True).data})

    @transaction.atomic
    def post(self, request, establishment_id):
        establishment = Establishment.objects.select_for_update().filter(id=establishment_id, status="pending").first()
        decision = request.data.get("decision")
        if not establishment or decision not in ("approve", "reject"):
            return Response({"success": False, "message": "Décision de vérification invalide."}, status=400)
        if decision == "reject":
            establishment.status = "rejected"
            establishment.save(update_fields=("status", "updated_at"))
            record_event(event_type="establishment.rejected", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "rejected", "status": "rejected"})
            return Response({"success": True, "data": payload(establishment)})
        try:
            with transaction.atomic():
                establishment.status = "active"
                establishment.activated_at = timezone.now()
                establishment.save(update_fields=("status", "activated_at", "updated_at"))
                access = provision_administrator(
                    establishment=establishment, assigned_by=request.user, email=establishment.email,
                    first_name=establishment.responsible_name, use_existing_account=request.data.get("use_existing_account") is True,
                )
        except AccountConflict as conflict:
            establishment.refresh_from_db()  # le point de sauvegarde annulé laisse la structure « en attente »
            return account_conflict_response(conflict)
        record_event(event_type="establishment.approved", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "approved", "status": "active"})
        return secret_response(access_response_data(establishment, access))


class StaffAdministratorInvitationView(APIView):
    """Nouvel accès pour une structure : régénère le mot de passe temporaire d'un responsable qui ne s'est pas encore connecté
    (même e‑mail par défaut), ou ouvre l'accès d'un autre responsable (remplacement, à confirmer). Un responsable qui a déjà
    choisi son mot de passe n'est jamais réinitialisé par l'équipe."""
    permission_classes = [IsAuthenticated, IsAdminUser]

    @transaction.atomic
    def post(self, request, establishment_id):
        establishment = Establishment.objects.select_for_update().filter(id=establishment_id, status="active").first()
        if not establishment:
            return Response({"success": False, "message": "Établissement actif introuvable."}, status=404)
        current = EstablishmentAdministrator.objects.select_for_update().filter(establishment=establishment, status="active").select_related("user").first()
        last = EstablishmentAdministrator.objects.filter(establishment=establishment).select_related("user").order_by("-started_at").first()
        previous = current or last
        email = str(request.data.get("email", "") or (previous.user.email if previous else "")).strip().lower()
        first_name = str(request.data.get("first_name", "")).strip()[:120]
        last_name = str(request.data.get("last_name", "")).strip()[:120]
        try:
            validate_email(email)
        except DjangoValidationError:
            return Response({"success": False, "message": "Une adresse e‑mail valide est requise."}, status=400)
        if current and current.user.email.lower() == email:
            if not has_pending_temporary_password(current.user):
                return Response({"success": False, "code": "already_active", "message": "Ce responsable a déjà activé son accès."}, status=409)
            password, expires_at = issue_temporary_password(current.user)
            record_event(event_type="establishment.administrator.password_reissued", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "reissued", "status": "temporary_password"})
            access = ProvisionedAccess(user=current.user, temporary_password=password, expires_at=expires_at, account_created=False)
            return secret_response(access_response_data(None, access))
        if current and request.data.get("confirm_replace") is not True:
            return Response({
                "success": False,
                "code": "administrator_exists",
                "message": "Cette structure a déjà un administrateur actif : il sera remplacé immédiatement par ce nouveau responsable.",
            }, status=409)
        replacing = bool(current and current.user.email.lower() != email)
        try:
            with transaction.atomic():
                access = provision_administrator(
                    establishment=establishment, assigned_by=request.user, email=email, first_name=first_name, last_name=last_name,
                    use_existing_account=request.data.get("use_existing_account") is True,
                )
        except AccountConflict as conflict:
            return account_conflict_response(conflict)
        if replacing:
            record_event(event_type="establishment.administrator.replaced", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "replaced", "status": "active"})
        return secret_response(access_response_data(None, access))


class StaffAdministratorInvitationRevokeView(APIView):
    """Retire l'accès d'un responsable qui ne s'est pas encore connecté : son mot de passe temporaire cesse de fonctionner."""
    permission_classes = [IsAuthenticated, IsAdminUser]

    @transaction.atomic
    def post(self, request, establishment_id):
        establishment = Establishment.objects.filter(id=establishment_id, status="active").first()
        if not establishment:
            return Response({"success": False, "message": "Établissement actif introuvable."}, status=404)
        admin = EstablishmentAdministrator.objects.select_for_update().filter(establishment=establishment, status="active").select_related("user").first()
        if not admin or not has_pending_temporary_password(admin.user):
            return Response({"success": False, "message": "Aucun accès en attente d’activation à révoquer."}, status=409)
        admin.status = "revoked"
        admin.ended_at = timezone.now()
        admin.save(update_fields=("status", "ended_at"))
        disable_temporary_password(admin.user)
        record_event(event_type="establishment.administrator.revoked", actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata={"action": "revoked", "status": "revoked"})
        return Response({"success": True, "data": {"revoked": 1}})


class StaffEstablishmentStatusView(APIView):
    """Suspend ou réactive une structure; le changement est réservé au staff et toujours journalisé."""
    permission_classes = [IsAuthenticated, IsAdminUser]
    REASONS = {"security_review", "compliance_review", "legal_request", "operational"}

    @transaction.atomic
    def post(self, request, establishment_id):
        establishment = Establishment.objects.select_for_update().filter(id=establishment_id).first()
        if not establishment:
            return Response({"success": False, "message": "Établissement introuvable."}, status=404)
        action = request.data.get("action")
        now = timezone.now()
        if action == "suspend":
            reason = str(request.data.get("reason", ""))
            if reason not in self.REASONS:
                return Response({"success": False, "message": "Choisissez un motif de suspension valide."}, status=400)
            if establishment.status != "active":
                return Response({"success": False, "message": "Seul un établissement actif peut être suspendu."}, status=409)
            establishment.status = "suspended"
            establishment.suspended_at = now
            establishment.suspended_by = request.user
            establishment.suspension_reason = reason
            event_type = "establishment.suspended"
            metadata = {"action": action, "status": "suspended", "reason_code": reason}
            fields = ("status", "suspended_at", "suspended_by", "suspension_reason", "updated_at")
        elif action == "reactivate":
            if establishment.status != "suspended":
                return Response({"success": False, "message": "Seul un établissement suspendu peut être réactivé."}, status=409)
            establishment.status = "active"
            event_type = "establishment.reactivated"
            metadata = {"action": action, "status": "active"}
            fields = ("status", "updated_at")
        else:
            return Response({"success": False, "message": "Action attendue : suspend ou reactivate."}, status=400)
        establishment.save(update_fields=fields)
        record_event(event_type=event_type, actor=request.user, actor_role="ecarnet_staff", establishment=establishment, metadata=metadata)
        # L'établissement ET son laboratoire l'apprennent tout de suite (les actions de gestion et l'accès aux dossiers sont bloqués pendant la suspension).
        suspended = establishment.status == "suspended"
        announce = {
            "kind": "establishment.suspended" if suspended else "establishment.reactivated",
            "title": "Structure suspendue" if suspended else "Structure réactivée",
            "body": (f"{establishment.name} est suspendue par l’équipe Mon E‑Carnet : la gestion et l’accès aux dossiers sont bloqués. Écrivez à l’équipe pour en connaître la raison."
                     if suspended else f"{establishment.name} est de nouveau active : la gestion et l’accès aux dossiers sont rétablis."),
            "event_key": f"{event_type}:{establishment.id}:{now.isoformat()}",
            "push_url": "/etablissement",
            "push_body": "L’état de votre structure a changé.",
        }
        notify_establishment_admins(establishment, **announce)
        notify_laboratory_admins(establishment, **{**announce, "push_url": "/laboratoire", "body": announce["body"].replace(establishment.name, f"{establishment.name} (votre établissement)", 1)})
        return Response({"success": True, "data": {"id": str(establishment.id), "status": establishment.status, "suspended_at": establishment.suspended_at, "suspension_reason": establishment.suspension_reason}})


class StaffEstablishmentAuditView(APIView):
    """Journal opérationnel d'une structure, sans identifiants patients ni contenu clinique."""
    permission_classes = [IsAuthenticated, IsAdminUser]

    def get(self, request, establishment_id):
        if not Establishment.objects.filter(id=establishment_id).exists():
            return Response({"success": False, "message": "Établissement introuvable."}, status=404)
        events = AuditEvent.objects.filter(establishment_id=establishment_id).filter(
            Q(event_type__startswith="establishment.")
            | Q(event_type__startswith="establishment_record.")
            | Q(event_type__startswith="membership.")
        ).select_related("actor").order_by("-created_at")[:100]
        items = [{
            "id": str(event.id),
            "event_type": event.event_type,
            "actor_role": event.actor_role,
            "actor": (f"{event.actor.first_name} {event.actor.last_name}".strip() or event.actor.email) if event.actor else "Système",
            "metadata": {key: event.metadata[key] for key in ("action", "status", "reason_code", "resource_count") if key in event.metadata},
            "created_at": event.created_at,
        } for event in events]
        return Response({"success": True, "data": {"items": items, "limit": 100}})


class EstablishmentInvitationPreviewView(APIView):
    """Permet à la page d'activation de s'adapter (nom de la structure, compte déjà existant) sans rien modifier."""
    permission_classes = [AllowAny]
    throttle_classes = [IpScopedThrottle]
    throttle_scope = "code_redeem"

    def get(self, request):
        raw_token = str(request.query_params.get("token", ""))
        invitation = EstablishmentAdminInvitation.objects.select_related("establishment").filter(token_hash=EstablishmentAdminInvitation.digest(raw_token)).first() if raw_token else None
        if not invitation or not invitation.is_usable:
            return Response({"success": False, "message": INVITATION_INVALID_MESSAGE}, status=400)
        return Response({"success": True, "data": {
            "establishment_name": invitation.establishment.name,
            "email_hint": mask_email(invitation.email),
            "account_exists": User.objects.filter(email__iexact=invitation.email).exists(),
            "needs_names": not (invitation.first_name and invitation.last_name),
        }})


class EstablishmentInvitationAcceptView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [IpScopedThrottle]
    throttle_scope = "code_redeem"

    @transaction.atomic
    def post(self, request):
        raw_token = str(request.data.get("token", ""))
        if not raw_token:
            return Response({"success": False, "message": "Le lien d’invitation est requis."}, status=400)
        invitation = EstablishmentAdminInvitation.objects.select_for_update().select_related("establishment").filter(token_hash=EstablishmentAdminInvitation.digest(raw_token)).first()
        if not invitation or not invitation.is_usable:
            return Response({"success": False, "message": INVITATION_INVALID_MESSAGE}, status=400)
        matches = list(User.objects.filter(email__iexact=invitation.email)[:2])
        if len(matches) > 1:
            return Response({"success": False, "message": "Impossible d’activer cette invitation."}, status=409)
        existing = matches[0] if matches else None
        if existing:
            # Un lien d'invitation ne doit jamais permettre de reprendre la main sur un compte existant (mot de passe
            # écrasé, identité modifiée) : la personne doit d'abord prouver qu'elle est ce compte en s'y connectant.
            if not (request.user.is_authenticated and request.user.pk == existing.pk):
                return Response({
                    "success": False,
                    "code": "account_exists",
                    "message": "Un compte Mon E‑Carnet existe déjà avec cette adresse. Connectez‑vous avec ce compte, puis rouvrez ce lien d’invitation.",
                }, status=409)
            user = existing
        else:
            password = str(request.data.get("password", ""))
            first_name = str(request.data.get("first_name", "") or invitation.first_name).strip()[:120]
            last_name = str(request.data.get("last_name", "") or invitation.last_name).strip()[:120]
            if not password:
                return Response({"success": False, "message": "Le mot de passe est requis."}, status=400)
            if not first_name or not last_name:
                return Response({"success": False, "message": "Le prénom et le nom sont requis."}, status=400)
            candidate = User(username=invitation.email, email=invitation.email, first_name=first_name, last_name=last_name)
            try:
                validate_password(password, user=candidate)
            except DjangoValidationError as exc:
                return Response({"success": False, "message": " ".join(exc.messages)}, status=400)
            user = User.objects.create_user(username=invitation.email, email=invitation.email, password=password, first_name=first_name, last_name=last_name)
        establishment = invitation.establishment
        EstablishmentAdministrator.objects.filter(establishment=establishment, status="active").update(status="ended", ended_at=timezone.now())
        EstablishmentAdministrator.objects.create(establishment=establishment, user=user, assigned_by=invitation.created_by, status="active")
        establishment.responsible_name = f"{user.first_name} {user.last_name}".strip()
        establishment.save(update_fields=("responsible_name", "updated_at"))
        context, _ = AccountContext.objects.get_or_create(user=user, role="establishment")
        context.is_active = True
        # L'onboarding de l'établissement est la fiche à compléter : il n'est « terminé » qu'une fois la fiche renseignée.
        context.onboarding_completed = establishment.is_profile_complete
        context.save(update_fields=("is_active", "onboarding_completed", "updated_at"))
        invitation.consumed_at = timezone.now()
        invitation.consumed_by = user
        invitation.save(update_fields=("consumed_at", "consumed_by"))
        record_event(event_type="establishment.invitation.consumed", actor=user, actor_role="establishment_administrator", establishment=establishment, metadata={"action": "consumed", "status": "active", "invitation_id": str(invitation.id)})
        return Response({"success": True, "data": {
            "establishment_id": str(establishment.id),
            "email": user.email,
            "account_created": existing is None,
            "profile_required": not establishment.is_profile_complete,
        }})


class EstablishmentDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id):
        if active_administrator(request.user, establishment_id) or Establishment.objects.filter(id=establishment_id, memberships__professional__user=request.user).exists():
            establishment = Establishment.objects.get(id=establishment_id)
            return Response({"success": True, "data": payload(establishment)})
        return Response({"success": False, "message": "Établissement indisponible dans votre contexte."}, status=404)


def store_logo(establishment, data_url):
    """Enregistre (ou retire, si vide) le logo. Production : Cloudinary. Développement et tests : image conservée en base."""
    if not data_url:
        establishment.logo_url = ""
        establishment.logo_data = ""
        return
    if CLOUDINARY_CONFIGURED:
        image = base64.b64decode(data_url.split(",", 1)[1], validate=True)
        result = cloudinary_upload(BytesIO(image), folder="establishments", public_id=f"{establishment.id}/logo", resource_type="image", delivery_type="upload")
        establishment.logo_url = result["secure_url"]
        establishment.logo_data = ""
    elif settings.DEBUG or getattr(settings, "RUNNING_TESTS", False):
        establishment.logo_url = ""
        establishment.logo_data = data_url
    else:
        raise ValidationError({"logo": "Le stockage des images n’est pas configuré sur ce serveur."})


class EstablishmentProfileView(APIView):
    """Fiche de l'établissement, complétée par son administrateur (onboarding) et modifiable ensuite.

    Modifiables : nom (pré‑rempli ; tout renommage est tracé — ancien nom, date, audit — et visible de l'équipe), type, ville,
    adresse / BP (facultative), téléphone, logo. Verrouillés : le responsable (déduit du compte) et l'e‑mail de contact, qui est
    toujours l'e‑mail du compte avec lequel l'équipe a ouvert l'accès."""
    permission_classes = [IsAuthenticated]
    LOCKED_FIELDS = ("responsible_name",)

    @staticmethod
    def body(establishment, user=None):
        missing = [field for field in PROFILE_FIELDS if not getattr(establishment, field)]
        locked = [*EstablishmentProfileView.LOCKED_FIELDS, "email"]
        data = {**payload(establishment), **location_payload(establishment), "required_fields": list(PROFILE_FIELDS), "locked_fields": locked, "missing_fields": missing, "profile_complete": not missing}
        if not data["email"] and user is not None:
            data["email"] = user.email  # affiché verrouillé : c'est l'e‑mail du compte, enregistré à la première sauvegarde
        # Établissement qui a demandé le rattachement (laboratoire interne) : l'administrateur du laboratoire le voit, verrouillé.
        data["parent_name"] = establishment.parent.name if establishment.parent_id else ""
        # Cachet et signature : seul un booléen sort ici, les images se lisent à part (route privée de l'administrateur).
        data["stamp_uploaded"] = bool(establishment.stamp_cloudinary_public_id)
        data["signature_uploaded"] = bool(establishment.signature_cloudinary_public_id)
        if establishment.is_laboratory:
            # Un laboratoire n'a pas de code interne à montrer, son type est verrouillé, et chacun de ses administrateurs voit SON e‑mail.
            data["internal_code"] = None
            data["locked_fields"] = [*locked, "establishment_type"]
            if user is not None:
                data["email"] = user.email
        return data

    def get(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        return Response({"success": True, "data": self.body(admin.establishment, request.user)})

    @transaction.atomic
    def patch(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        establishment = Establishment.objects.select_for_update().get(pk=admin.establishment_id)
        for field in self.LOCKED_FIELDS:
            if field in request.data and str(request.data[field]).strip() != getattr(establishment, field):
                return Response({"success": False, "message": "Le responsable est déduit du compte qui a ouvert l’accès : écrivez à l’équipe Mon E‑Carnet pour le modifier."}, status=400)
        if establishment.is_laboratory and "establishment_type" in request.data and str(request.data["establishment_type"]).strip() != establishment.establishment_type:
            return Response({"success": False, "message": "Le type d’un laboratoire est verrouillé : c’est « Laboratoire »."}, status=400)
        previous_name = establishment.name
        previous_place = (establishment.city, establishment.address)
        serializer = EstablishmentProfileSerializer(establishment, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        location_changes = {key: serializer.validated_data[key] for key in LOCATION_FIELDS if key in serializer.validated_data}
        logo = serializer.validated_data.get("logo")  # None = non envoyé ; "" = retirer
        establishment = serializer.save()
        renamed = establishment.name != previous_name
        if renamed:
            establishment.original_name = establishment.original_name or previous_name
            establishment.name_updated_at = timezone.now()
        # E‑mail de contact = e‑mail du compte du responsable (verrouillé) : jamais saisi, jamais pris dans la requête.
        # Laboratoire interne : plusieurs administrateurs, l'e‑mail de la structure reste celui du premier.
        if not (establishment.is_laboratory and establishment.email):
            establishment.email = request.user.email
        if logo is not None:
            store_logo(establishment, logo)
        establishment.save()
        try:
            apply_location_update(establishment, user=request.user, changes=location_changes, place_changed=(establishment.city, establishment.address) != previous_place)
        except InvalidLocation as refusal:
            transaction.set_rollback(True)  # la fiche n'est enregistrée qu'en entier : une position refusée n'emporte pas un changement de nom à moitié appliqué
            return Response({"success": False, "code": refusal.code, "message": str(refusal)}, status=400)
        first_completion = establishment.is_profile_complete and establishment.profile_completed_at is None
        if first_completion:
            establishment.profile_completed_at = timezone.now()
            establishment.save(update_fields=("profile_completed_at", "updated_at"))
        if establishment.is_profile_complete:
            AccountContext.objects.filter(user=request.user, role="establishment").update(onboarding_completed=True)
        action = "completed" if first_completion else "updated"
        record_event(event_type=f"establishment.profile.{action}", actor=request.user, actor_role="establishment_administrator", establishment=establishment, metadata={"action": action, "status": establishment.status})
        if renamed:
            record_event(event_type="establishment.name.changed", actor=request.user, actor_role="establishment_administrator", establishment=establishment, metadata={"action": "renamed", "status": establishment.status})
        if logo is not None:
            record_event(event_type="establishment.logo.updated", actor=request.user, actor_role="establishment_administrator", establishment=establishment, metadata={"action": "removed" if not logo else "updated", "status": establishment.status})
        return Response({"success": True, "data": self.body(establishment, request.user)})


class EstablishmentLogoView(APIView):
    """Logo conservé en base (développement et tests uniquement). En production, `logo` est l'URL Cloudinary et cette route n'est pas utilisée."""
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id):
        establishment = Establishment.objects.filter(pk=establishment_id).only("logo_data").first()
        if not establishment or not establishment.logo_data:
            raise Http404
        try:
            image = base64.b64decode(establishment.logo_data.split(",", 1)[1], validate=True)
        except (IndexError, ValueError, binascii.Error):
            raise Http404
        response = HttpResponse(image, content_type="image/webp")
        response["Cache-Control"] = "private, max-age=3600"
        response["X-Content-Type-Options"] = "nosniff"
        return response


class EstablishmentPrescriptionTemplateView(APIView):
    """Modèle d'ordonnance : seulement l'en-tête et le pied de page. Le reste de la feuille se lit sur la fiche de l'établissement."""
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        template, _ = PrescriptionTemplate.objects.get_or_create(establishment=admin.establishment)
        return Response({"success": True, "data": PrescriptionTemplateSerializer(template).data})

    @transaction.atomic
    def patch(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        template, _ = PrescriptionTemplate.objects.select_for_update().get_or_create(establishment=admin.establishment)
        serializer = PrescriptionTemplateSerializer(template, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        template = serializer.save()
        record_event(event_type="establishment.prescription_template.updated", actor=request.user, actor_role="establishment_administrator", establishment=admin.establishment, metadata={"action": "updated", "resource_type": "prescription_template", "status": admin.establishment.status})
        return Response({"success": True, "data": PrescriptionTemplateSerializer(template).data})


class EstablishmentJoinCodeCreateView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        if admin.establishment.is_laboratory:
            # Un laboratoire ne reçoit pas de médecins : pas de code de rattachement.
            return Response({"success": False, "message": "Un laboratoire ne peut pas émettre de code médecin."}, status=403)
        if not admin.establishment.is_profile_complete:
            return Response({"success": False, "code": "profile_incomplete", "message": "Complétez d’abord la fiche de votre établissement avant de créer un code médecin."}, status=409)
        raw_code = f"ECM-{secrets.token_urlsafe(9).upper()}"
        join_code = EstablishmentJoinCode.objects.create(
            establishment=admin.establishment,
            code_hash=EstablishmentJoinCode.digest(raw_code),
            code_encrypted=seal_code(raw_code),
            expires_at=timezone.now() + timedelta(hours=48),
            created_by=request.user,
        )
        record_event(event_type="establishment.join_code.created", actor=request.user, actor_role="establishment_administrator", establishment=admin.establishment, metadata={"action": "created", "status": "active", "join_code_id": str(join_code.id)})
        return Response({"success": True, "data": {"code": raw_code, "expires_at": join_code.expires_at, "join_code_id": str(join_code.id)}}, status=201)


def member_avatar_url(membership):
    """Photo du médecin pour l'administrateur de sa structure : URL externe telle quelle, ou route dédiée si l'image est stockée en base."""
    profile = getattr(membership.professional.user, "account_profile", None)
    if not profile:
        return ""
    if profile.avatar_data:
        return f"/api/v1/establishments/{membership.establishment_id}/memberships/{membership.id}/avatar/?v={int(profile.updated_at.timestamp())}"
    return profile.avatar_url or ""


def member_age(user):
    """Âge en années tiré du carnet patient du médecin, jamais sa date de naissance."""
    birth = getattr(getattr(user, "patient_profile", None), "birth_date", None)
    if not birth:
        return None
    today = timezone.localdate()
    years = today.year - birth.year - ((today.month, today.day) < (birth.month, birth.day))
    return years if 0 <= years < 130 else None


class EstablishmentMemberAvatarView(APIView):
    """Photo d'un médecin rattaché (ou ayant demandé son rattachement), servie à l'administrateur de la structure uniquement."""
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id, membership_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            raise Http404
        membership = EstablishmentMembership.objects.filter(id=membership_id, establishment=admin.establishment, status__in=("pending", "active")).select_related("professional__user").first()
        profile = getattr(membership.professional.user, "account_profile", None) if membership else None
        if not profile or not profile.avatar_data:
            raise Http404
        try:
            image = base64.b64decode(profile.avatar_data.split(",", 1)[1], validate=True)
        except (IndexError, ValueError, binascii.Error):
            raise Http404
        response = HttpResponse(image, content_type="image/webp")
        response["Cache-Control"] = "private, max-age=3600"
        response["X-Content-Type-Options"] = "nosniff"
        return response


class EstablishmentActiveJoinCodesView(APIView):
    """Codes médecin encore valables (non utilisés, non révoqués, non expirés), réaffichés à l'administrateur pendant leurs 48 h."""
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        codes = EstablishmentJoinCode.objects.filter(establishment=admin.establishment)
        purge_dead_codes(codes)
        usable = codes.filter(consumed_at__isnull=True, revoked_at__isnull=True, expires_at__gt=timezone.now()).exclude(code_encrypted="").order_by("-created_at")
        data = [{"id": str(item.id), "code": unseal_code(item.code_encrypted), "expires_at": item.expires_at, "created_at": item.created_at} for item in usable]
        response = Response({"success": True, "data": [item for item in data if item["code"]]})
        response["Cache-Control"] = "no-store"
        return response


class EstablishmentActiveJoinCodeCountView(APIView):
    permission_classes = [IsAuthenticated]
    def get(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        now = timezone.now()
        count = EstablishmentJoinCode.objects.filter(establishment=admin.establishment, consumed_at__isnull=True, revoked_at__isnull=True, expires_at__gt=now).exclude(code_encrypted="").count()
        response = Response({"success": True, "data": {"count": count}})
        response["Cache-Control"] = "private, no-store"
        return response

class EstablishmentMembershipListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, establishment_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)
        items = EstablishmentMembership.objects.filter(establishment=admin.establishment).select_related("professional__user__patient_profile")
        data = MembershipSerializer(items, many=True).data
        for item, membership in zip(data, items):
            user = membership.professional.user
            item["professional_name"] = f"{user.first_name} {user.last_name}".strip() or membership.professional.professional_title
            item["professional_first_name"] = user.first_name
            item["professional_last_name"] = user.last_name
            item["professional_email"] = user.email
            item["professional_avatar_url"] = member_avatar_url(membership)
            item["professional_title"] = membership.professional.professional_title
            item["professional_specialty"] = membership.professional.specialty
            item["professional_age"] = member_age(user)
        return Response({"success": True, "data": data})


class MembershipMedicalReferentView(APIView):
    """Désignation médicale réservée à l'administrateur actif de la structure."""

    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request, establishment_id, membership_id):
        admin = active_administrator(request.user, establishment_id)
        if not admin:
            return Response({"success": False, "message": "Vous n’êtes pas administrateur de cet établissement actif."}, status=403)

        value = request.data.get("is_medical_referent")
        if type(value) is not bool:
            return Response({"success": False, "message": "is_medical_referent doit être un booléen."}, status=400)

        membership = (
            EstablishmentMembership.objects.select_for_update()
            .select_related("professional__user")
            .filter(
                id=membership_id,
                establishment=admin.establishment,
                status="active",
                professional__verification_status="verified",
            )
            .first()
        )
        if not membership:
            return Response({"success": False, "message": "Le rattachement actif et vérifié est introuvable."}, status=404)
        if membership.professional.user_id == request.user.id:
            return Response({"success": False, "message": "Un administrateur ne peut pas se désigner lui-même référent médical."}, status=403)

        if membership.is_medical_referent != value:
            membership.is_medical_referent = value
            membership.save(update_fields=("is_medical_referent",))
            record_event(
                event_type="establishment.medical_referent_changed",
                actor=request.user,
                actor_role="establishment_administrator",
                establishment=admin.establishment,
                metadata={"action": "designated" if value else "removed", "membership_id": str(membership.id), "is_medical_referent": value},
            )
            from apps.care.push import send_push_to_user
            transaction.on_commit(lambda: send_push_to_user(
                membership.professional.user_id,
                kind="establishment.medical_referent_changed",
                title="Qualité de référent médical mise à jour",
                body=("Vous êtes désigné comme référent médical pour un établissement." if value else "Votre qualité de référent médical a été retirée."),
                url="/professionnel/consultations",
                data={"establishment_id": str(admin.establishment_id), "membership_id": str(membership.id), "is_medical_referent": value},
            ))

        return Response({"success": True, "data": MembershipSerializer(membership).data})


class EstablishmentJoinCodeRedeemView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "code_redeem"

    @transaction.atomic
    def post(self, request):
        profile = getattr(request.user, "professional_profile", None)
        raw_code = str(request.data.get("code", "")).strip()
        if not profile or not raw_code:
            return Response({"success": False, "message": "Compte professionnel et code médecin requis."}, status=400)
        if request.data.get("agreement_accepted") is not True or request.data.get("agreement_version") != MEMBERSHIP_AGREEMENT_VERSION:
            return Response({"success": False, "message": "Veuillez accepter les conditions de rattachement à jour avant de valider le code."}, status=400)
        join_code = EstablishmentJoinCode.objects.select_for_update().select_related("establishment").filter(code_hash=EstablishmentJoinCode.digest(raw_code)).first()
        if not join_code or not join_code.is_usable or join_code.establishment.status != "active":
            return Response({"success": False, "message": "Ce code est invalide, expiré, révoqué ou déjà utilisé."}, status=400)
        membership, created = EstablishmentMembership.objects.get_or_create(establishment=join_code.establishment, professional=profile)
        if not created and membership.status in ("pending", "active"):
            return Response({"success": False, "message": "Une demande existe déjà pour ce médecin et cet établissement."}, status=409)
        membership.status = "pending"
        membership.is_medical_referent = False
        membership.requested_at = timezone.now()
        membership.reviewed_at = None
        membership.left_at = None
        membership.agreement_version = MEMBERSHIP_AGREEMENT_VERSION
        membership.agreement_accepted_at = timezone.now()
        membership.agreement_accepted_by = request.user
        membership.save(update_fields=("status", "is_medical_referent", "requested_at", "reviewed_at", "left_at", "agreement_version", "agreement_accepted_at", "agreement_accepted_by"))
        join_code.consumed_at = timezone.now()
        join_code.code_encrypted = ""
        join_code.save(update_fields=("consumed_at", "code_encrypted"))
        record_event(event_type="establishment.join_code.consumed", actor=request.user, actor_role="professional", establishment=join_code.establishment, metadata={"action": "consumed", "status": "pending", "join_code_id": str(join_code.id), "membership_id": str(membership.id)})
        record_event(event_type="membership.requested", actor=request.user, actor_role="professional", establishment=join_code.establishment, metadata={"action": "requested", "status": "pending", "membership_id": str(membership.id), "agreement_version": membership.agreement_version, "agreement_accepted_at": membership.agreement_accepted_at.isoformat()})
        # Chaque administrateur actif apprend tout de suite qu'une demande attend sa décision (badge + notification, sans nom dans le push).
        person = f"{request.user.first_name} {request.user.last_name}".strip() or "Un médecin"
        for administrator in EstablishmentAdministrator.objects.filter(establishment=join_code.establishment, status="active").select_related("user"):
            notify_user(
                administrator.user, join_code.establishment, kind="membership.request", title="Nouvelle demande de rattachement",
                body=f"{person} demande à rejoindre {join_code.establishment.name}. Confirmez ou refusez depuis « Demandes ».",
                event_key=f"membership-request:{membership.id}:{membership.requested_at.isoformat()}",
                push_url="/etablissement/demandes", push_body="Un médecin demande son rattachement.",
            )
        # Le nom de l'établissement sert au modal « demande envoyée à X » (la demande attend la confirmation de l'établissement).
        return Response({"success": True, "data": {**MembershipSerializer(membership).data, "establishment_name": join_code.establishment.name}}, status=201 if created else 200)


class MembershipRequestView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, establishment_id):
        return Response({"success": False, "message": "Cette route utilise un ancien code permanent. Saisissez le code médecin temporaire dans /join-codes/redeem/."}, status=410)


class MembershipDecisionView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request, establishment_id, membership_id):
        admin = active_administrator(request.user, establishment_id)
        establishment = admin.establishment if admin else None
        # Seule une demande en attente se décide : une approbation ne ressuscite ni un rattachement quitté, ni un refus, ni un rattachement déjà actif.
        membership = EstablishmentMembership.objects.select_for_update().filter(id=membership_id, establishment=establishment, status="pending").first()
        decision = request.data.get("decision")
        if not establishment or not membership or decision not in ("approve", "refuse"):
            return Response({"success": False, "message": "Décision de rattachement invalide."}, status=400)
        if decision == "approve" and (not membership.agreement_accepted_at or not membership.agreement_version):
            return Response({"success": False, "message": "Aucune acceptation des conditions de rattachement enregistrée."}, status=409)
        membership.status = "active" if decision == "approve" else "refused"
        membership.reviewed_at = timezone.now()
        membership.save(update_fields=("status", "reviewed_at"))
        record_event(event_type=f"membership.{decision}", actor=request.user, actor_role="establishment_administrator", establishment=establishment, metadata={"action": decision, "status": membership.status, "membership_id": str(membership.id)})
        approved = decision == "approve"
        notify_user(
            membership.professional.user, establishment,
            kind="membership.approved" if approved else "membership.refused",
            title="Rattachement accepté" if approved else "Rattachement refusé",
            body=(f"{establishment.name} a accepté votre demande : vous êtes rattaché(e) et vos onglets d’établissement sont disponibles."
                  if approved else f"{establishment.name} n’a pas retenu votre demande de rattachement."),
            event_key=f"membership-{decision}:{membership.id}:{membership.reviewed_at.isoformat()}",
            push_url="/professionnel",
            push_body="Votre demande de rattachement a reçu une réponse.",
        )
        return Response({"success": True, "data": MembershipSerializer(membership).data})


class MembershipLeaveView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request, establishment_id):
        profile = getattr(request.user, "professional_profile", None)
        membership = EstablishmentMembership.objects.filter(establishment_id=establishment_id, professional=profile, status="active").select_related("establishment").first() if profile else None
        if not membership:
            return Response({"success": False, "message": "Aucun rattachement actif à quitter."}, status=404)
        membership.status = "terminated"
        membership.is_medical_referent = False
        membership.left_at = timezone.now()
        membership.reviewed_at = membership.left_at
        membership.save(update_fields=("status", "is_medical_referent", "left_at", "reviewed_at"))
        if profile.active_establishment_id == membership.establishment_id:
            profile.active_establishment = None
            profile.save(update_fields=("active_establishment", "updated_at"))
        record_event(event_type="membership.terminated_by_professional", actor=request.user, actor_role="professional", establishment=membership.establishment, metadata={"action": "terminated", "membership_id": str(membership.id), "reason": "professional_initiated"})
        person = f"{request.user.first_name} {request.user.last_name}".strip() or "Un médecin"
        notify_establishment_admins(
            membership.establishment, kind="membership.left", title="Un médecin a quitté l’établissement",
            body=f"{person} a mis fin à son rattachement à {membership.establishment.name}.",
            event_key=f"membership-left:{membership.id}:{membership.left_at.isoformat()}", push_url="/etablissement/medecins", push_body="Un médecin a quitté votre établissement.",
        )
        return Response({"success": True, "data": MembershipSerializer(membership).data})


class MembershipTerminateByEstablishmentView(APIView):
    permission_classes = [IsAuthenticated]
    @transaction.atomic
    def post(self, request, establishment_id, membership_id):
        admin = active_administrator(request.user, establishment_id)
        membership = EstablishmentMembership.objects.select_for_update().filter(
            id=membership_id, establishment_id=establishment_id, status="active"
        ).select_related("professional__user").first() if admin else None
        if not membership:
            return Response({"success": False, "message": "Rattachement actif introuvable ou action non autorisée."}, status=404)
        # Le motif est obligatoire : le professionnel le lira à sa prochaine connexion (un push l'avertit sans le révéler).
        reason, reason_error = clean_reason(request.data.get("reason"))
        if reason_error:
            return Response({"success": False, "message": reason_error}, status=400)
        now = timezone.now()
        membership.status = "terminated"
        membership.is_medical_referent = False
        membership.left_at = now
        membership.reviewed_at = now
        membership.terminated_by_establishment = True
        membership.termination_reason = reason
        membership.termination_notice_seen_at = None
        membership.save(update_fields=("status", "is_medical_referent", "left_at", "reviewed_at", "terminated_by_establishment", "termination_reason", "termination_notice_seen_at"))
        profile = membership.professional
        if profile.active_establishment_id == membership.establishment_id:
            profile.active_establishment = None
            profile.save(update_fields=("active_establishment", "updated_at"))
        record_event(event_type="membership.terminated_by_establishment", actor=request.user, actor_role="establishment_administrator", establishment=membership.establishment, metadata={"action": "terminated", "membership_id": str(membership.id), "reason": "establishment_initiated"})
        notify_revoked(profile.user_id, "membership.revoked", url="/professionnel")
        notify_user(
            profile.user, membership.establishment, kind="membership.revoked", title="Rattachement retiré",
            body=f"{membership.establishment.name} a mis fin à votre rattachement. Le motif s’affiche à votre prochaine connexion.",
            event_key=f"membership-revoked:{membership.id}:{now.isoformat()}", push=False,
        )
        return Response({"success": True, "data": MembershipSerializer(membership).data})


class SetActiveEstablishmentView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def post(self, request):
        profile = getattr(request.user, "professional_profile", None)
        membership = EstablishmentMembership.objects.filter(professional=profile, establishment_id=request.data.get("establishment_id"), status="active", establishment__status="active").select_related("establishment").first() if profile else None
        if not membership:
            return Response({"success": False, "message": "Vous n’êtes pas rattaché à cet établissement actif."}, status=403)
        profile.active_establishment = membership.establishment
        profile.save(update_fields=("active_establishment", "updated_at"))
        record_event(event_type="establishment.selected", actor=request.user, actor_role="professional", establishment=membership.establishment, metadata={"action": "selected", "status": membership.status})
        return Response({"success": True, "data": {"active_establishment": str(membership.establishment_id)}})
