"""Audit A02 : le QR d'urgence est traçable, ne redevient jamais valable une fois coupé, et son jeton ne fuit pas dans les journaux."""
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from apps.audit.models import AuditEvent
from apps.care.models import PatientNotification
from config.log_masking import mask_secret_path
from .models import PatientEmergencyCard, PatientProfile
from .views import QR_READ_EVENT, qr_signature

User = get_user_model()
CARD_URL = "/api/v1/patient/emergency-card/"


def token_of(card):
    return f"{card.id}.{card.qr_version}.{qr_signature(card.id, card.qr_version)}"


class EmergencyCardTraceabilityTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="qr-trace-patient", password="password")
        self.profile = PatientProfile.objects.create(user=self.user)
        self.card = PatientEmergencyCard.objects.create(patient=self.profile, qr_enabled=True)
        self.owner = APIClient()
        self.owner.force_authenticate(self.user)

    def public_read(self, token=None):
        return APIClient().get(f"{CARD_URL}qr/{token or token_of(self.card)}/")

    def test_a_public_read_leaves_a_trace_without_alerting_or_storing_the_token(self):
        self.assertEqual(self.public_read().status_code, 200)
        events = AuditEvent.objects.filter(event_type=QR_READ_EVENT, patient=self.profile)
        self.assertEqual(events.count(), 1)
        event = events.get()
        self.assertIsNone(event.actor)
        self.assertEqual(event.actor_role, "public")
        self.assertNotIn(token_of(self.card), str(event.metadata))
        self.assertFalse(PatientNotification.objects.filter(patient=self.profile).exists())  # PAT-20 : aucune alerte

    def test_a_refused_read_leaves_no_trace(self):
        self.assertEqual(self.public_read(token="not-a-token").status_code, 404)
        self.assertEqual(self.public_read(token=f"{self.card.id}.1.{'0' * 64}").status_code, 404)
        self.assertFalse(AuditEvent.objects.filter(event_type=QR_READ_EVENT).exists())

    def test_the_owner_sees_how_many_times_the_qr_was_read_and_when(self):
        before = self.owner.get(CARD_URL).data["data"]
        self.assertEqual(before["qr_reads_30d"], 0)
        self.assertIsNone(before["qr_last_read_at"])
        self.public_read()
        self.public_read()
        after = self.owner.get(CARD_URL).data["data"]
        self.assertEqual(after["qr_reads_30d"], 2)
        self.assertTrue(after["qr_last_read_at"])
        # La carte publique, elle, ne révèle jamais ces compteurs.
        self.assertNotIn("qr_reads_30d", self.public_read().data["data"])

    def test_an_unavailable_journal_never_blocks_an_emergency_read(self):
        with mock.patch("apps.patients.views.record_event", side_effect=RuntimeError("journal indisponible")):
            with self.assertLogs("apps.patients.views", level="ERROR"):
                response = self.public_read()
        self.assertEqual(response.status_code, 200)

    def test_a_cut_qr_never_becomes_valid_again_and_the_api_no_longer_activates_it(self):
        first = token_of(PatientEmergencyCard.objects.get(pk=self.card.pk))
        self.assertEqual(self.owner.patch(CARD_URL, {"qr_enabled": False}, format="json").status_code, 200)
        self.assertEqual(self.public_read(token=first).status_code, 404)
        # Décision du 13/12/2026 : l'API refuse l'activation, y compris pour rallumer un QR coupé.
        reactivated = self.owner.patch(CARD_URL, {"qr_enabled": True}, format="json")
        self.assertEqual(reactivated.status_code, 400)
        self.assertIn("ne peut plus être activé", str(reactivated.data))
        card = PatientEmergencyCard.objects.get(pk=self.card.pk)
        self.assertFalse(card.qr_enabled)
        self.assertEqual(card.qr_version, 1, "aucun nouveau jeton n'est émis")
        self.assertEqual(self.owner.get(CARD_URL).data["data"]["qr_token"], "")
        self.assertEqual(self.public_read(token=first).status_code, 404)

    def test_asking_to_activate_is_refused_even_on_an_active_qr_and_changes_nothing(self):
        current = self.owner.get(CARD_URL).data["data"]["qr_token"]
        self.assertTrue(current)
        self.assertEqual(self.owner.patch(CARD_URL, {"qr_enabled": True}, format="json").status_code, 400)
        self.assertEqual(self.owner.get(CARD_URL).data["data"]["qr_token"], current)
        self.assertEqual(self.public_read(token=current).status_code, 200)

    def test_a_card_that_never_had_a_qr_cannot_get_one_through_the_api(self):
        other = User.objects.create_user(username="qr-never-active", password="password")
        client = APIClient()
        client.force_authenticate(other)
        self.assertFalse(client.get(CARD_URL).data["data"]["qr_enabled"])
        self.assertEqual(client.patch(CARD_URL, {"qr_enabled": True}, format="json").status_code, 400)
        data = client.get(CARD_URL).data["data"]
        self.assertFalse(data["qr_enabled"])
        self.assertEqual(data["qr_token"], "")
        # Couper un QR déjà coupé reste permis (idempotent).
        self.assertEqual(client.patch(CARD_URL, {"qr_enabled": False}, format="json").status_code, 200)


class GunicornLogMaskingTests(TestCase):
    def test_the_qr_token_is_masked_in_access_log_lines(self):
        token = "0b1c2d3e-0000-4000-8000-000000000000.2.abcdef"
        line = f"GET /api/v1/patient/emergency-card/qr/{token}/ HTTP/1.1"
        masked = mask_secret_path(line)
        self.assertNotIn(token, masked)
        self.assertIn("/emergency-card/qr/***/", masked)

    def test_other_paths_and_non_strings_are_left_alone(self):
        self.assertEqual(mask_secret_path("/api/v1/health/ready/"), "/api/v1/health/ready/")
        self.assertEqual(mask_secret_path("/api/v1/patient/emergency-card/"), "/api/v1/patient/emergency-card/")
        self.assertIsNone(mask_secret_path(None))
