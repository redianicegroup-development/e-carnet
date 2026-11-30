"""Bouton « RDV » de la consultation : le médecin donne le prochain rendez-vous au patient dont il tient l'accès.

Le rendez-vous est rattaché au médecin et à l'établissement de l'accès, et confirmé d'office (c'est le médecin qui le fixe).
Le patient le voit dans son agenda et reçoit une notification ; l'acte est journalisé. Il faut un accès actif couvrant
au moins la pré-consultation : sans lui, le médecin ne connaît pas ce patient et ne peut rien lui fixer.
"""
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import record_event
from apps.identity.throttles import WriteScopedThrottle
from apps.professionals.access import professional_clinical_access_error

from .models import AccessGrant, Appointment
from .notifications import notify_patient
from .serializers import ProfessionalAppointmentSerializer, ProposeAppointmentSerializer
from .services import SELF_ACCESS_MESSAGE, is_own_patient_file, require_scope

REASON_MAX = 240  # longueur du champ Appointment.reason


class GiveAppointmentSerializer(ProposeAppointmentSerializer):
    reason = serializers.CharField(required=True, max_length=REASON_MAX, allow_blank=False, trim_whitespace=True)


class ProfessionalGiveAppointmentView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [WriteScopedThrottle]
    throttle_scope = "appointment_give"

    @transaction.atomic
    def post(self, request, grant_id):
        profile = getattr(request.user, "professional_profile", None)
        access_error = professional_clinical_access_error(profile)
        if access_error:
            return Response({"success": False, "message": access_error}, status=403)
        grant = AccessGrant.objects.filter(
            pk=grant_id,
            professional=profile,
            establishment=profile.active_establishment,
        ).select_related("patient", "establishment").first()
        if not grant:
            return Response({"success": False, "message": "Autorisation introuvable dans votre périmètre."}, status=404)
        if is_own_patient_file(profile, grant.patient):
            return Response({"success": False, "code": "self_access", "message": SELF_ACCESS_MESSAGE}, status=403)
        try:
            require_scope(grant, "preconsultation")
        except PermissionDenied as exc:
            return Response({"success": False, "message": str(exc.detail)}, status=403)

        serializer = GiveAppointmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        appointment = Appointment.objects.create(
            patient=grant.patient,
            professional=profile,
            establishment=grant.establishment,
            reason=data["reason"],
            starts_at=data["starts_at"],
            ends_at=data.get("ends_at"),
            status="confirmed",
        )
        record_event(
            event_type="appointment.given",
            actor=request.user,
            actor_role="professional",
            patient=grant.patient,
            establishment=grant.establishment,
            access_grant=grant,
            metadata={"action": "given", "appointment_id": str(appointment.id), "status": appointment.status, "resource_type": "appointment"},
        )
        notify_patient(
            grant.patient,
            kind="appointment.created",
            title="Nouveau rendez-vous",
            body=f"{grant.establishment.name} vous a donné un rendez-vous. Retrouvez-le dans votre agenda.",
            metadata={"appointment_id": str(appointment.id), "status": appointment.status},
        )
        return Response({"success": True, "data": ProfessionalAppointmentSerializer(appointment).data}, status=201)
