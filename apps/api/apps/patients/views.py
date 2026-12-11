import hashlib
import hmac
import logging
import uuid
from datetime import date, timedelta
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Max
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.audit.models import AuditEvent
from apps.audit.services import record_event
from apps.establishments.models import EstablishmentRecordOpening, EstablishmentRecordOpeningClosure
from apps.identity.throttles import IpScopedThrottle, WriteScopedThrottle
from apps.care.notifications import notify_patient
from .access import PatientAccess
from .models import ClinicalDeclaration, PatientEmergencyCard, PatientProfile, PatientRepresentation, RepresentationTransferRequest, TrustedContactDelegation
from .serializers import ClinicalDeclarationSerializer, PatientEmergencyCardSerializer, PatientProfileSerializer
from .allergy_rules import ALLERGY_STATE_LABELS, is_allergy_state
from .avatars import child_avatar, clean_avatar_data, clear_child_avatar, store_child_avatar
from .child_deletion import anonymize_child_profile, clean_deletion_request


def _forget_closed_pilot_profiles(request):
    """Niveau de pilote baissé : un profil enfant ou une délégation choisis avant ne servent plus. On revient au compte lui-même
    (sans cela, le serveur continuerait d'agir sur le carnet d'un enfant alors que les carnets enfants sont fermés)."""
    from apps.identity.pilot import feature_enabled
    session = getattr(request, "session", None)
    if session is None:
        return
    if session.get("active_patient_profile_id") and not feature_enabled("children"):
        session.pop("active_patient_profile_id", None)
    if session.get("active_delegation_id") and not feature_enabled("trusted_contacts"):
        session.pop("active_delegation_id", None)


def profile_for(user, request=None, scope=None):
    if request is not None:
        _forget_closed_pilot_profiles(request)
    if request is not None and request.session.get("active_delegation_id"):
        delegation = TrustedContactDelegation.objects.select_related("patient").filter(
            pk=request.session.get("active_delegation_id"),
            delegate=user,
            status="active",
            patient__user__isnull=False,
        ).first()
        if not delegation:
            raise PermissionDenied("La délégation sélectionnée n’est plus active.")
        if delegation.expires_at and delegation.expires_at <= timezone.now():
            TrustedContactDelegation.objects.filter(pk=delegation.pk, status="active").update(status="expired", updated_at=timezone.now())
            raise PermissionDenied("La délégation sélectionnée est expirée.")
        if request.method not in {"GET", "HEAD", "OPTIONS"} or scope not in set(delegation.scopes or []):
            raise PermissionDenied("Ce proche dispose uniquement d’une lecture limitée de la fiche d’urgence.")
        request.patient_access = PatientAccess(mode="delegate", delegation=delegation, scopes=frozenset(delegation.scopes or []))
        delegation.last_used_at = timezone.now()
        delegation.save(update_fields=("last_used_at", "updated_at"))
        record_event(
            event_type="delegation.accessed",
            actor=user,
            actor_role="delegate",
            patient=delegation.patient,
            metadata={"action": "accessed", "delegation_id": str(delegation.id), "scope": scope},
        )
        notify_patient(
            delegation.patient,
            kind="delegation.accessed",
            title="Votre fiche d’urgence a été consultée",
            body="Un proche de confiance a consulté votre fiche d’urgence.",
            metadata={"delegation_id": str(delegation.id), "scope": scope},
            coalesce_key=f"delegation-access:{delegation.id}:{timezone.localdate().isoformat()}",
            window=timedelta(days=1),
        )
        return delegation.patient
    selected_id = request.session.get("active_patient_profile_id") if request is not None else None
    if selected_id:
        representation = PatientRepresentation.objects.select_related("patient").filter(
            guardian=user,
            patient_id=selected_id,
            status="active",
            patient__user__isnull=True,
        ).first()
        if not representation:
            raise PermissionDenied("Le lien de représentation n’est plus actif. Sélectionnez un dossier autorisé.")
        if request is not None and not getattr(request, "_represented_profile_audited", False):
            record_event(
                event_type="patient.represented_profile.accessed",
                actor=user,
                actor_role="guardian",
                patient=representation.patient,
                metadata={"action": "accessed", "resource_type": "represented_patient"},
            )
            request._represented_profile_audited = True
        if request is not None:
            request.patient_access = PatientAccess(mode="guardian")
        return representation.patient
    profile, _ = PatientProfile.objects.get_or_create(user=user)
    if request is not None:
        request.patient_access = PatientAccess(mode="owner")
    return profile


def age_on(birth_date, today=None):
    today = today or timezone.localdate()
    return today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))


def require_patient_context(user):
    if not user.account_contexts.filter(role="patient", is_active=True).exists():
        raise PermissionDenied("Cette action est réservée à un compte dans l’espace Patient.")


def patient_actor_role(request):
    return "guardian" if request.session.get("active_patient_profile_id") else "patient"


def relationship_payload(representation, active_id=None):
    patient = representation.patient
    latest_transfer = representation.transfer_requests.order_by("-created_at").first()
    return {
        "id": str(representation.id),
        "patient_id": str(patient.id),
        "first_name": patient.display_first_name(),
        "last_name": patient.display_last_name(),
        "avatar_url": child_avatar(patient),
        "birth_date": patient.birth_date.isoformat() if patient.birth_date else None,
        "relationship": representation.relationship,
        "status": representation.status,
        "transfer_status": latest_transfer.status if latest_transfer else None,
        "is_active": str(patient.id) == str(active_id),
        "created_at": representation.created_at.isoformat(),
    }


class PatientRepresentationListCreateView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "representation_changes"

    def get(self, request):
        require_patient_context(request.user)
        items = PatientRepresentation.objects.filter(
            guardian=request.user,
            status__in=("active", "revoked"),
            patient__user__isnull=True,
        ).select_related("patient").prefetch_related("transfer_requests")
        return Response({
            "success": True,
            "data": [relationship_payload(item, request.session.get("active_patient_profile_id")) for item in items],
        })

    @transaction.atomic
    def post(self, request):
        require_patient_context(request.user)
        first_name = str(request.data.get("first_name", "")).strip()
        last_name = str(request.data.get("last_name", "")).strip()
        birth_date_raw = request.data.get("birth_date")
        relationship = request.data.get("relationship")
        if not first_name or len(first_name) > 80 or not last_name or len(last_name) > 80:
            return Response({"success": False, "message": "Saisissez le prénom et le nom (80 caractères maximum)."}, status=400)
        if relationship not in dict(PatientRepresentation.RELATION_CHOICES):
            return Response({"success": False, "message": "Choisissez le lien avec la personne représentée."}, status=400)
        try:
            birth_date = date.fromisoformat(birth_date_raw) if birth_date_raw else None
        except (TypeError, ValueError):
            birth_date = None
        if not birth_date or birth_date > timezone.localdate():
            return Response({"success": False, "message": "Saisissez une date de naissance valide."}, status=400)
        legal_age = getattr(settings, "ECARNET_REPRESENTATION_LEGAL_AGE", None)
        if legal_age is None:
            return Response({"success": False, "message": "Le seuil d’âge légal doit être configuré après validation juridique avant de créer des profils représentés."}, status=503)
        if age_on(birth_date) >= legal_age:
            return Response({"success": False, "message": "Un adulte doit autoriser lui-même une délégation. Cette action ne crée que des profils de personnes mineures."}, status=403)
        if relationship != "child":
            return Response({"success": False, "message": "La délégation à un adulte exige son autorisation explicite; elle n’est pas activée dans cette version."}, status=403)
        if request.data.get("legal_representative_confirmed") is not True:
            return Response({"success": False, "message": "Confirmez être autorisé à représenter légalement cet enfant."}, status=400)
        try:
            avatar_data = clean_avatar_data(request.data.get("avatar_data"))
        except ValueError as error:
            return Response({"success": False, "message": str(error)}, status=400)
        patient = PatientProfile.objects.create(
            user=None,
            first_name=first_name,
            last_name=last_name,
            birth_date=birth_date,
        )
        store_child_avatar(patient, avatar_data)
        representation = PatientRepresentation.objects.create(
            guardian=request.user,
            patient=patient,
            relationship=relationship,
        )
        record_event(
            event_type="patient.representation.created",
            actor=request.user,
            actor_role="guardian",
            patient=patient,
            metadata={"action": "created", "resource_type": "represented_patient", "resource_id": str(patient.id)},
        )
        return Response({"success": True, "data": relationship_payload(representation)}, status=status.HTTP_201_CREATED)


class PatientRepresentationActiveView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        require_patient_context(request.user)
        patient_id = serializers.UUIDField().run_validation(request.data.get("patient_id"))
        representation = PatientRepresentation.objects.select_related("patient").filter(
            guardian=request.user,
            patient_id=patient_id,
            status="active",
            patient__user__isnull=True,
        ).first()
        if not representation:
            return Response({"success": False, "message": "Ce profil n’est pas accessible depuis votre compte."}, status=404)
        request.session["active_patient_profile_id"] = str(representation.patient_id)
        record_event(
            event_type="patient.representation.selected",
            actor=request.user,
            actor_role="guardian",
            patient=representation.patient,
            metadata={"action": "selected", "resource_type": "represented_patient"},
        )
        return Response({"success": True, "data": relationship_payload(representation, representation.patient_id)})

    def delete(self, request):
        require_patient_context(request.user)
        previous_id = request.session.pop("active_patient_profile_id", None)
        if previous_id:
            representation = PatientRepresentation.objects.filter(
                guardian=request.user,
                patient_id=previous_id,
                status="active",
            ).select_related("patient").first()
            if representation:
                record_event(
                    event_type="patient.representation.selection_cleared",
                    actor=request.user,
                    actor_role="guardian",
                    patient=representation.patient,
                    metadata={"action": "selection_cleared", "resource_type": "represented_patient"},
                )
        return Response({"success": True, "data": None})


class PatientRepresentationDetailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "representation_changes"

    @transaction.atomic
    def delete(self, request, pk):
        require_patient_context(request.user)
        representation = PatientRepresentation.objects.select_for_update().filter(
            pk=pk,
            guardian=request.user,
            status="active",
        ).select_related("patient").first()
        if not representation:
            return Response({"success": False, "message": "Ce lien de représentation n’est pas actif."}, status=404)
        representation.status = "revoked"
        representation.save(update_fields=("status", "updated_at"))
        if request.session.get("active_patient_profile_id") == str(representation.patient_id):
            request.session.pop("active_patient_profile_id", None)
        record_event(
            event_type="patient.representation.revoked",
            actor=request.user,
            actor_role="guardian",
            patient=representation.patient,
            metadata={"action": "revoked", "resource_type": "represented_patient"},
        )
        return Response({"success": True, "data": None})

    @transaction.atomic
    def patch(self, request, pk):
        require_patient_context(request.user)
        representation = PatientRepresentation.objects.select_for_update().filter(
            pk=pk,
            guardian=request.user,
            status="revoked",
            patient__user__isnull=True,
        ).select_related("patient").first()
        if not representation:
            return Response({"success": False, "message": "Ce lien ne peut pas être réactivé."}, status=404)
        if PatientRepresentation.objects.filter(patient=representation.patient, status="active").exists():
            return Response({"success": False, "message": "Un autre représentant a déjà un lien actif pour ce dossier."}, status=409)
        representation.status = "active"
        representation.save(update_fields=("status", "updated_at"))
        record_event(
            event_type="patient.representation.reactivated",
            actor=request.user,
            actor_role="guardian",
            patient=representation.patient,
            metadata={"action": "reactivated", "resource_type": "represented_patient"},
        )
        return Response({"success": True, "data": relationship_payload(representation)})


class PatientRepresentationAvatarView(APIView):
    """Ajouter, remplacer ou retirer la photo d'un enfant représenté. Le représentant la voit partout où l'enfant apparaît dans son compte
    (liste des profils, « Pour qui est cette consultation ? », menu de changement de profil) : tout est lu dans la même liste."""
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "representation_changes"

    @transaction.atomic
    def patch(self, request, pk):
        require_patient_context(request.user)
        representation = PatientRepresentation.objects.select_for_update().filter(
            pk=pk, guardian=request.user, status="active", patient__user__isnull=True,
        ).select_related("patient").first()
        if not representation:
            return Response({"success": False, "message": "Ce profil n’est pas actif."}, status=404)
        try:
            avatar_data = clean_avatar_data(request.data.get("avatar_data"))
        except ValueError as error:
            return Response({"success": False, "message": str(error)}, status=400)
        if avatar_data:
            store_child_avatar(representation.patient, avatar_data)
        else:
            clear_child_avatar(representation.patient)
        record_event(
            event_type="patient.represented_profile.photo_changed",
            actor=request.user,
            actor_role="guardian",
            patient=representation.patient,
            metadata={"action": "photo_removed" if not avatar_data else "photo_changed", "resource_type": "represented_patient"},
        )
        representation.refresh_from_db()
        return Response({"success": True, "data": relationship_payload(representation, request.session.get("active_patient_profile_id"))})


class PatientRepresentationDeleteView(APIView):
    """Supprimer définitivement un profil d'enfant, avec motif (voir child_deletion.py). Réservé au représentant, lien actif ou révoqué."""
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "representation_changes"

    def post(self, request, pk):
        require_patient_context(request.user)
        try:
            reason, details = clean_deletion_request(request.data)
        except ValueError as error:
            return Response({"success": False, "message": str(error)}, status=400)
        try:
            with transaction.atomic():
                representation = PatientRepresentation.objects.select_for_update().filter(
                    pk=pk, guardian=request.user, status__in=("active", "revoked"), patient__user__isnull=True,
                ).select_related("patient").first()
                if not representation:
                    return Response({"success": False, "message": "Ce profil n’existe plus ou ne peut pas être supprimé."}, status=404)
                anonymize_child_profile(representation.patient)
                representation.status = "deleted"
                representation.deletion_reason = reason
                representation.deletion_details = details
                representation.deleted_at = timezone.now()
                representation.save(update_fields=("status", "deletion_reason", "deletion_details", "deleted_at", "updated_at"))
                if request.session.get("active_patient_profile_id") == str(representation.patient_id):
                    request.session.pop("active_patient_profile_id", None)
                record_event(
                    event_type="patient.representation.deleted",
                    actor=request.user,
                    actor_role="guardian",
                    patient=representation.patient,
                    metadata={"action": "deleted", "resource_type": "represented_patient", "reason_code": reason},
                )
        except RuntimeError as error:
            return Response({"success": False, "message": str(error)}, status=502)
        return Response({"success": True, "data": None})


class RepresentationTransferRequestView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "representation_transfer"

    @transaction.atomic
    def post(self, request):
        require_patient_context(request.user)
        patient_id = serializers.UUIDField().run_validation(request.data.get("patient_id"))
        representation = PatientRepresentation.objects.select_for_update().filter(
            patient_id=patient_id,
            status="active",
            patient__user__isnull=True,
            relationship="child",
        ).exclude(guardian=request.user).select_related("patient").first()
        if not representation:
            return Response({"success": False, "message": "Aucun profil représenté correspondant n’est disponible."}, status=404)
        if not representation.patient.birth_date:
            return Response({"success": False, "message": "La date de naissance du profil doit être renseignée avant toute demande."}, status=409)
        if not (request.user.has_usable_password() or request.user.auth_identities.exists()):
            return Response({"success": False, "message": "Configurez d’abord une méthode de connexion sur votre compte."}, status=409)
        if PatientProfile.objects.filter(user=request.user).exists():
            return Response({"success": False, "message": "Ce compte possède déjà un dossier patient. Contactez l’assistance pour éviter toute fusion de dossiers."}, status=409)
        legal_age = getattr(settings, "ECARNET_REPRESENTATION_LEGAL_AGE", None)
        if legal_age is None:
            return Response({"success": False, "message": "Le seuil d’âge légal doit être configuré après validation juridique avant d’ouvrir les demandes."}, status=503)
        if age_on(representation.patient.birth_date) < legal_age:
            return Response({"success": False, "message": "Le seuil d’âge légal configuré n’est pas encore atteint."}, status=403)
        if RepresentationTransferRequest.objects.filter(representation=representation, status="pending").exists():
            return Response({"success": False, "message": "Une demande de transfert est déjà en cours."}, status=409)
        transfer = RepresentationTransferRequest.objects.create(
            representation=representation,
            applicant=request.user,
        )
        record_event(
            event_type="patient.representation.transfer_requested",
            actor=request.user,
            actor_role=patient_actor_role(request),
            patient=representation.patient,
            metadata={"action": "transfer_requested", "resource_type": "represented_patient"},
        )
        return Response({
            "success": True,
            "data": {"id": str(transfer.id), "status": transfer.status},
        }, status=status.HTTP_201_CREATED)


class RepresentationTransferReviewView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not request.user.is_superuser:
            raise PermissionDenied("Accès réservé aux administrateurs autorisés.")
        transfers = RepresentationTransferRequest.objects.filter(status="pending").select_related(
            "applicant",
            "representation__patient",
        )
        record_event(
            event_type="patient.representation.transfer_queue_viewed",
            actor=request.user,
            actor_role="admin",
            metadata={"action": "transfer_queue_viewed"},
        )
        return Response({
            "success": True,
            "data": [{
                "id": str(transfer.id),
                "applicant": {
                    "first_name": transfer.applicant.first_name,
                    "last_name": transfer.applicant.last_name,
                    "email": transfer.applicant.email,
                },
                "patient": {
                    "first_name": transfer.representation.patient.display_first_name(),
                    "last_name": transfer.representation.patient.display_last_name(),
                    "birth_date": transfer.representation.patient.birth_date.isoformat() if transfer.representation.patient.birth_date else None,
                },
                "created_at": transfer.created_at.isoformat(),
            } for transfer in transfers],
        })

    def patch(self, request, pk):
        if not request.user.is_superuser:
            raise PermissionDenied("Accès réservé aux administrateurs autorisés.")
        decision = request.data.get("decision")
        if decision not in ("approve", "reject"):
            return Response({"success": False, "message": "Choisissez approve ou reject."}, status=400)
        if decision == "approve" and request.data.get("age_verified") is not True:
            return Response({"success": False, "message": "Une vérification manuelle de l’âge légal est obligatoire."}, status=400)
        if decision == "approve" and request.data.get("identity_verified") is not True:
            return Response({"success": False, "message": "Une vérification manuelle de l’identité du demandeur est obligatoire."}, status=400)
        with transaction.atomic():
            transfer = RepresentationTransferRequest.objects.select_for_update().select_related(
                "representation__patient",
            ).filter(pk=pk, status="pending").first()
            if not transfer:
                return Response({"success": False, "message": "Demande de transfert introuvable ou déjà traitée."}, status=404)
            representation = transfer.representation
            patient = representation.patient
            if decision == "approve":
                legal_age = getattr(settings, "ECARNET_REPRESENTATION_LEGAL_AGE", None)
                if legal_age is None or not patient.birth_date or age_on(patient.birth_date) < legal_age:
                    return Response({"success": False, "message": "Le seuil d’âge légal n’est pas configuré ou n’est pas atteint."}, status=409)
                if patient.user_id or PatientProfile.objects.filter(user=transfer.applicant).exists():
                    return Response({"success": False, "message": "Le transfert créerait un conflit de dossiers; aucune donnée n’a été modifiée."}, status=409)
                patient.user = transfer.applicant
                patient.save(update_fields=("user", "updated_at"))
                representation.status = "transferred"
                representation.save(update_fields=("status", "updated_at"))
                transfer.status = "approved"
            else:
                transfer.status = "rejected"
            transfer.reviewed_by = request.user
            transfer.reviewed_at = timezone.now()
            transfer.age_verified = decision == "approve"
            transfer.identity_verified = decision == "approve"
            transfer.save(update_fields=("status", "reviewed_by", "reviewed_at", "age_verified", "identity_verified"))
            record_event(
                event_type=f"patient.representation.transfer_{transfer.status}",
                actor=request.user,
                actor_role="admin",
                patient=patient,
                metadata={"action": f"transfer_{transfer.status}", "resource_type": "represented_patient"},
            )
        return Response({"success": True, "data": {"id": str(transfer.id), "status": transfer.status}})


class PatientProfileView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"success": True, "data": PatientProfileSerializer(profile_for(request.user, request)).data})

    def patch(self, request):
        profile = profile_for(request.user, request)
        serializer = PatientProfileSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"success": True, "data": serializer.data})


class PatientRecordViewsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        patient = profile_for(request.user, request)
        summaries = (
            EstablishmentRecordOpening.objects.filter(patient=patient)
            .values("establishment_id", "establishment__name")
            .annotate(openings_count=Count("id"), last_opened_at=Max("opened_at"))
            .order_by("-last_opened_at", "establishment__name")
        )
        data = {
            str(row["establishment_id"]): {
                "establishment_id": str(row["establishment_id"]),
                "establishment_name": row["establishment__name"],
                "openings_count": row["openings_count"],
                "last_opened_at": row["last_opened_at"],
                "openings": [],
            }
            for row in summaries
        }
        reason_labels = dict(EstablishmentRecordOpening.REASON_CHOICES)
        openings = (
            EstablishmentRecordOpening.objects.filter(patient=patient)
            .select_related("establishment", "opened_by")
            .order_by("-opened_at")[:100]
        )
        for opening in openings:
            actor = opening.opened_by
            data[str(opening.establishment_id)]["openings"].append({
                "opening_id": str(opening.id),
                "who": actor.get_full_name().strip() or getattr(actor, "email", "") or actor.get_username(),
                "role": opening.opened_by_role,
                "when": opening.opened_at,
                "reason_category": opening.reason_category,
                "reason_label": reason_labels[opening.reason_category],
                "reason_note": opening.reason_note,
                "status": "clôturé" if EstablishmentRecordOpeningClosure.objects.filter(opening=opening).exists() else "ouvert",
                "closed_at": (EstablishmentRecordOpeningClosure.objects.filter(opening=opening).values_list("closed_at", flat=True).first()),
            })

        response = Response({"success": True, "data": list(data.values())})
        response["Cache-Control"] = "private, no-store"
        return response


class DeclarationListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        items = ClinicalDeclaration.objects.filter(patient=profile_for(request.user, request), status="declared")
        return Response({"success": True, "data": ClinicalDeclarationSerializer(items, many=True).data})

    @transaction.atomic
    def post(self, request):
        serializer = ClinicalDeclarationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        kind = serializer.validated_data["kind"]
        # UX-01 : un état d'allergie (« Aucune allergie connue », « Je ne sais pas ») se comporte comme une valeur unique, et ne coexiste pas avec de vraies allergies.
        is_allergy_state_choice = kind == "allergy" and is_allergy_state(serializer.validated_data["label"])
        if kind == "allergy":
            owner = profile_for(request.user, request)
            declared_allergies = ClinicalDeclaration.objects.filter(patient=owner, kind="allergy", status="declared")
            if is_allergy_state_choice and declared_allergies.exclude(label__in=ALLERGY_STATE_LABELS).exists():
                return Response({"success": False, "message": "Retirez d’abord les allergies déjà déclarées pour indiquer ce choix."}, status=status.HTTP_400_BAD_REQUEST)
            if not is_allergy_state_choice:
                declared_allergies.filter(label__in=ALLERGY_STATE_LABELS).update(status="cancelled")
        if kind in ClinicalDeclaration.SINGLETON_KINDS or is_allergy_state_choice:
            # Groupe sanguin, ville, contact d’urgence : une seule valeur active, la nouvelle remplace l’ancienne.
            patient = profile_for(request.user, request)
            ClinicalDeclaration.objects.filter(patient=patient, kind=kind, status="declared").update(status="cancelled")
            previous = ClinicalDeclaration.objects.filter(patient=patient, kind=kind, label=serializer.validated_data["label"]).first()
            if previous:
                previous.details = serializer.validated_data.get("details", "")
                previous.status = "declared"
                previous.save(update_fields=("details", "status", "updated_at"))
                record_event(event_type="clinical_declaration.created", actor=request.user, actor_role=patient_actor_role(request), patient=patient, metadata={"action": "created", "declaration_id": str(previous.id), "status": previous.status})
                return Response({"success": True, "data": ClinicalDeclarationSerializer(previous).data}, status=status.HTTP_200_OK)
        try:
            item = ClinicalDeclaration.objects.create(patient=profile_for(request.user, request), **serializer.validated_data)
        except IntegrityError:
            return Response({"success": False, "message": "Cette déclaration existe déjà."}, status=status.HTTP_409_CONFLICT)
        record_event(event_type="clinical_declaration.created", actor=request.user, actor_role=patient_actor_role(request), patient=item.patient, metadata={"action": "created", "declaration_id": str(item.id), "status": item.status})
        return Response({"success": True, "data": ClinicalDeclarationSerializer(item).data}, status=status.HTTP_201_CREATED)


class DeclarationDetailView(APIView):
    permission_classes = [IsAuthenticated]

    @transaction.atomic
    def delete(self, request, pk):
        item = ClinicalDeclaration.objects.filter(pk=pk, patient=profile_for(request.user, request), status="declared").first()
        if not item:
            return Response({"success": False, "message": "Déclaration introuvable."}, status=status.HTTP_404_NOT_FOUND)
        item.status = "cancelled"
        item.save(update_fields=("status", "updated_at"))
        record_event(event_type="clinical_declaration.cancelled", actor=request.user, actor_role=patient_actor_role(request), patient=item.patient, metadata={"action": "cancelled", "declaration_id": str(item.id), "status": item.status})
        return Response({"success": True, "data": {"id": str(item.id), "status": item.status}})


logger = logging.getLogger(__name__)


def qr_signature(card_id, version):
    message = f"ecarnet-emergency-v1:{card_id}:{version}".encode()
    return hmac.new(settings.SECRET_KEY.encode(), message, hashlib.sha256).hexdigest()


EMERGENCY_CARD_KINDS = ("blood_group", "city", "emergency_contact", "height", "weight", "allergy", "treatment")


def emergency_card_data(card, *, public=False):
    """Ce que la carte montre, lu en direct dans le carnet : aucune copie, donc aucune mise à jour à pousser."""
    declarations = ClinicalDeclaration.objects.filter(patient=card.patient, status="declared")
    latest = lambda kind: declarations.filter(kind=kind).order_by("-updated_at").first()
    # Seules les catégories que la carte AFFICHE y figurent : la carte publique ne doit pas révéler qu'une déclaration d'une autre catégorie
    # (intervention, implant, autre information médicale, antécédent) existe.
    provenance = {
        item.kind: {
            "code": "patient_declared",
            "label": "Déclaré par le patient — non confirmé par un professionnel",
        }
        for item in declarations.filter(kind__in=EMERGENCY_CARD_KINDS)
    }
    blood, city, contact = latest("blood_group"), latest("city"), latest("emergency_contact")
    height, weight = latest("height"), latest("weight")
    display_height = f"{height.label} cm" if height else ""
    display_weight = f"{weight.label} kg" if weight else ""
    data = {
        # Carte d’urgence virtuelle : identité minimale (nom, prénom, ville) choisie par le titulaire, affichée telle quelle au scan.
        "first_name": card.patient.display_first_name(),
        "last_name": card.patient.display_last_name(),
        "city": city.label if city else "",
        "blood_group": blood.label if blood else "",
        "height_cm": display_height,
        "weight_kg": display_weight,
        "allergies": list(declarations.filter(kind="allergy").values("label", "details", declared_at=F("updated_at"))),
        "treatments": list(declarations.filter(kind="treatment").values("label", "details")),
        "contact_name": contact.label if contact else "",
        "contact_phone": contact.details if contact else "",
        "declarations_provenance": provenance,
        "updated_at": max(
            card.updated_at,
            card.patient.updated_at,
            declarations.order_by("-updated_at").values_list("updated_at", flat=True).first() or card.updated_at,
        ).isoformat(),
    }
    if not public:
        data.update({
            "qr_enabled": card.qr_enabled,
            # Le jeton change à chaque réactivation (qr_version) : un ancien jeton ne redevient jamais valable.
            "qr_token": f"{card.id}.{card.qr_version}.{qr_signature(card.id, card.qr_version)}" if card.qr_enabled else "",
        })
        data.update(emergency_card_read_summary(card))
    return data


QR_READ_EVENT = "emergency_card.qr_read"
QR_READ_WINDOW_DAYS = 30


def emergency_card_read_summary(card):
    """Ce que le titulaire voit des lectures publiques de son QR : combien de fois et quand pour la dernière fois (audit A02)."""
    reads = AuditEvent.objects.filter(patient=card.patient, event_type=QR_READ_EVENT)
    since = timezone.now() - timedelta(days=QR_READ_WINDOW_DAYS)
    last = reads.order_by("-created_at").values_list("created_at", flat=True).first()
    return {
        "qr_reads_30d": reads.filter(created_at__gte=since).count(),
        "qr_last_read_at": last.isoformat() if last else None,
    }


def record_public_qr_read(card):
    """Journalise la lecture publique sans jamais empêcher la lecture : en urgence, la carte prime sur le journal.

    Pas d'alerte au patient (décision PAT-20) : seulement une trace qu'il peut consulter."""
    try:
        with transaction.atomic():
            record_event(
                event_type=QR_READ_EVENT,
                actor=None,
                actor_role="public",
                patient=card.patient,
                metadata={"action": "read", "method": "qr_scan", "resource_type": "emergency_card", "resource_id": str(card.id)},
            )
    except Exception:  # noqa: BLE001 - le journal est indisponible : on sert quand même la carte
        logger.exception("Journal de lecture du QR d'urgence indisponible.")


def hide_qr_from_delegate(request, data):
    """Un proche délégué voit la carte, jamais le jeton du QR ni ses lectures (le jeton ouvre la carte sans connexion)."""
    if getattr(getattr(request, "patient_access", None), "mode", None) == "delegate":
        for key in ("qr_token", "qr_enabled", "qr_reads_30d", "qr_last_read_at"):
            data.pop(key, None)
    return data


class PatientEmergencyCardView(APIView):
    permission_classes = [IsAuthenticated]
    MOVED_TO_CARNET = ("city", "contact_name", "contact_phone", "offline_declaration_ids")

    def get(self, request):
        card, _ = PatientEmergencyCard.objects.get_or_create(patient=profile_for(request.user, request, scope="emergency_card"))
        return Response({"success": True, "data": hide_qr_from_delegate(request, emergency_card_data(card))})

    def patch(self, request):
        # Une ancienne version de l’application (PWA en cache) peut encore envoyer ces champs : mieux vaut refuser que les ignorer en silence.
        if any(key in request.data for key in self.MOVED_TO_CARNET):
            return Response({"success": False, "message": "La ville et le contact d’urgence se modifient maintenant dans votre carnet. Actualisez l’application."}, status=400)
        card, _ = PatientEmergencyCard.objects.get_or_create(patient=profile_for(request.user, request))
        serializer = PatientEmergencyCardSerializer(card, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        record_event(
            event_type="patient.emergency_card.updated",
            actor=request.user,
            actor_role=patient_actor_role(request),
            patient=card.patient,
            metadata={"action": "updated", "scope": sorted(serializer.validated_data.keys()), "resource_type": "emergency_card", "resource_id": str(card.id)},
        )
        return Response({"success": True, "data": hide_qr_from_delegate(request, emergency_card_data(card))})


class EmergencyCardQrView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [IpScopedThrottle]
    throttle_scope = "emergency_card_public"

    def get(self, request, token):
        try:
            raw_id, raw_version, signature = token.split(".", 2)
            card_id = uuid.UUID(raw_id)
            version = int(raw_version)
        except (ValueError, AttributeError, TypeError):
            return Response({"success": False, "message": "Cette carte d’urgence n’est pas disponible."}, status=status.HTTP_404_NOT_FOUND)
        card = PatientEmergencyCard.objects.select_related("patient").filter(pk=card_id, qr_enabled=True, qr_version=version).first()
        if not card or not hmac.compare_digest(signature, qr_signature(card.id, version)):
            return Response({"success": False, "message": "Cette carte d’urgence n’est pas disponible."}, status=status.HTTP_404_NOT_FOUND)
        # Carte publique : ce sont des déclarations du patient, confirmées ou non par un médecin. Sa consultation ne déclenche aucune alerte (décision PAT-20),
        # mais elle laisse une trace que le titulaire retrouve dans sa carte (nombre de lectures, dernière lecture).
        record_public_qr_read(card)
        response = Response({"success": True, "data": emergency_card_data(card, public=True)})
        response["Cache-Control"] = "private, no-store, max-age=0"
        response["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        response["Referrer-Policy"] = "no-referrer"
        return response
