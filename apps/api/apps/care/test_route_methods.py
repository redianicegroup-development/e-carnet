"""Audit N5 : chaque route à `pk` et chaque route sans `pk` n'accepte plus que la méthode que l'interface utilise (405 sinon, jamais 500)."""
import uuid

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from apps.patients.models import PatientProfile
from .models import PatientNotification

User = get_user_model()
NOTIFICATIONS = "/api/v1/patient/care/notifications/"
TRANSFERS = "/api/v1/patient/representations/transfers/"


class RouteMethodsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="route-methods", email="routes@example.test", password="long-password-123")
        self.patient = PatientProfile.objects.create(user=self.user, first_name="Routes", last_name="Patient")
        self.client = APIClient(raise_request_exception=False)
        self.client.force_authenticate(self.user)

    def test_notification_list_accepts_only_get(self):
        self.assertEqual(self.client.get(NOTIFICATIONS).status_code, 200)
        self.assertEqual(self.client.patch(NOTIFICATIONS, {}, format="json").status_code, 405)

    def test_marking_a_notification_as_read_accepts_only_patch(self):
        item = PatientNotification.objects.create(patient=self.patient, kind="test", title="Titre", body="Message")
        url = f"{NOTIFICATIONS}{item.pk}/read/"
        self.assertEqual(self.client.get(url).status_code, 405)
        response = self.client.patch(url, {}, format="json")
        self.assertEqual(response.status_code, 200)
        item.refresh_from_db()
        self.assertIsNotNone(item.read_at)

    def test_marking_an_unknown_notification_as_read_is_a_404(self):
        self.assertEqual(self.client.patch(f"{NOTIFICATIONS}{uuid.uuid4()}/read/", {}, format="json").status_code, 404)

    def test_transfer_review_list_accepts_only_get(self):
        admin = User.objects.create_user(username="route-admin", email="route-admin@example.test", password="long-password-123", is_superuser=True)
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(admin)
        self.assertEqual(client.get(f"{TRANSFERS}review/").status_code, 200)
        self.assertEqual(client.patch(f"{TRANSFERS}review/", {}, format="json").status_code, 405)
        # Un patient n'a de toute façon pas accès à la liste : refus net, jamais d'erreur serveur.
        self.assertEqual(self.client.get(f"{TRANSFERS}review/").status_code, 403)

    def test_transfer_decision_accepts_only_patch(self):
        url = f"{TRANSFERS}{uuid.uuid4()}/review/"
        admin = User.objects.create_user(username="route-admin2", email="route-admin2@example.test", password="long-password-123", is_superuser=True)
        client = APIClient(raise_request_exception=False)
        client.force_authenticate(admin)
        self.assertEqual(client.get(url).status_code, 405)
        self.assertIn(client.patch(url, {}, format="json").status_code, (400, 404))
