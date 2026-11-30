"""Bouton « RDV » de la consultation : le médecin donne un rendez-vous au patient de l'accès actif."""
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.audit.models import AuditEvent
from apps.patients.models import PatientProfile
from .models import Appointment, PatientNotification
from .tests import make_clinic_doctor, make_grant

User = get_user_model()
URL = "/api/v1/patient/care/professional/access-grants/{}/appointments/"


class ProfessionalGiveAppointmentTests(TestCase):
    def setUp(self):
        self.patient = PatientProfile.objects.create(user=User.objects.create_user(username="give-rdv-patient", password="local-test-password"))
        creator = User.objects.create_user(username="give-rdv-creator", password="local-test-password")
        self.doctor, self.profile, self.establishment = make_clinic_doctor(creator, "give-rdv")
        self.client = APIClient()
        self.client.force_authenticate(self.doctor)
        self.starts = timezone.now() + timedelta(days=3)

    def give(self, grant, **extra):
        payload = {"starts_at": self.starts.isoformat(), "ends_at": (self.starts + timedelta(minutes=30)).isoformat(), "reason": "Contrôle de la tension", **extra}
        return self.client.post(URL.format(grant.id), payload, format="json")

    def test_active_grant_creates_a_confirmed_appointment_for_the_patient(self):
        grant = make_grant(self.patient, self.profile, self.establishment, ["preconsultation"])
        response = self.give(grant)
        self.assertEqual(response.status_code, 201)
        appointment = Appointment.objects.get(pk=response.data["data"]["id"])
        self.assertEqual(appointment.patient, self.patient)
        self.assertEqual(appointment.professional, self.profile)
        self.assertEqual(appointment.establishment, self.establishment)
        self.assertEqual(appointment.status, "confirmed")
        self.assertIn("patient_name", response.data["data"])
        self.assertTrue(AuditEvent.objects.filter(event_type="appointment.given", patient=self.patient).exists())
        self.assertTrue(PatientNotification.objects.filter(patient=self.patient, kind="appointment.created").exists())

    def test_past_slot_is_refused(self):
        grant = make_grant(self.patient, self.profile, self.establishment, ["preconsultation"])
        response = self.give(grant, starts_at=(timezone.now() - timedelta(hours=1)).isoformat(), ends_at=None)
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Appointment.objects.exists())

    def test_closed_grant_is_refused(self):
        grant = make_grant(self.patient, self.profile, self.establishment, ["preconsultation"], status="revoked")
        self.assertEqual(self.give(grant).status_code, 403)
        self.assertFalse(Appointment.objects.exists())

    def test_another_professional_cannot_use_the_grant(self):
        grant = make_grant(self.patient, self.profile, self.establishment, ["preconsultation"])
        other, _, _ = make_clinic_doctor(User.objects.create_user(username="give-rdv-other-creator", password="local-test-password"), "give-rdv-other")
        self.client.force_authenticate(other)
        self.assertEqual(self.give(grant).status_code, 404)
        self.assertFalse(Appointment.objects.exists())
