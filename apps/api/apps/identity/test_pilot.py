"""Pilotes de lancement : niveau choisi dans la console, fonctions fermées par le serveur, liste envoyée aux écrans."""
from types import SimpleNamespace

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.audit.models import AuditEvent
from apps.patients.models import PatientProfile
from apps.patients.views import _forget_closed_pilot_profiles
from .models import PlatformPilot
from .pilot import FEATURES, RULES, current_level, feature_allowed, feature_enabled

User = get_user_model()
PILOT = "/api/v1/identity/admin/pilot/"
ME = "/api/v1/identity/me/"
VACCINATIONS = "/api/v1/patient/care/vaccinations/"


class PilotLevelTests(TestCase):
    def setUp(self):
        self.root = User.objects.create_user(username="pilot-root", password="local-test-password", is_superuser=True, is_staff=True)
        self.root_client = APIClient()
        self.root_client.force_authenticate(self.root)
        self.patient_user = User.objects.create_user(username="pilot-patient", password="local-test-password")
        self.patient = PatientProfile.objects.create(user=self.patient_user)
        self.client = APIClient()
        self.client.force_authenticate(self.patient_user)

    def set_level(self, level):
        response = self.root_client.patch(PILOT, {"level": level}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        return response

    def test_without_choice_the_whole_app_is_open(self):
        self.assertEqual(current_level(), 3)
        response = self.root_client.get(PILOT)
        self.assertEqual(response.data["data"]["source"], "default")
        self.assertEqual(response.data["data"]["level"], 3)

    @override_settings(ECARNET_PILOT_LEVEL=1)
    def test_settings_give_the_starting_level(self):
        self.assertEqual(current_level(), 1)

    def test_only_the_superadmin_can_read_or_change_the_level(self):
        self.assertEqual(self.client.get(PILOT).status_code, 403)
        self.assertEqual(self.client.patch(PILOT, {"level": 1}, format="json").status_code, 403)
        self.assertFalse(PlatformPilot.objects.exists())

    def test_invalid_level_is_refused(self):
        for value in (0, 4, "x", None):
            self.assertEqual(self.root_client.patch(PILOT, {"level": value}, format="json").status_code, 400)
        self.assertFalse(PlatformPilot.objects.exists())

    def test_change_is_saved_and_audited(self):
        response = self.set_level(1)
        data = response.data["data"]
        self.assertEqual(data["level"], 1)
        self.assertEqual(data["source"], "console")
        self.assertEqual([item["key"] for item in data["features"] if item["open"]], ["ads"], "pilote 1 : seules les bannières sont une fonction ouverte")
        event = AuditEvent.objects.get(event_type="admin.pilot.level_changed")
        self.assertEqual(event.actor, self.root)
        self.assertEqual(event.metadata["scope"], "pilote-1")
        self.assertEqual(PlatformPilot.objects.get().updated_by, self.root)

    def test_me_lists_the_open_features(self):
        self.set_level(1)
        pilot = self.client.get(ME).data["data"]["pilot"]
        self.assertEqual(pilot, {"level": 1, "features": ["ads"]}, "le pilote 1 n'ouvre que les bannières, en plus de la consultation qui n'est pas une « fonction »")
        self.set_level(2)
        features = set(self.client.get(ME).data["data"]["pilot"]["features"])
        self.assertIn("vaccinations", features)
        self.assertIn("appointments", features)
        self.assertNotIn("follow_up_plans", features)
        self.assertNotIn("billing", features)

    @override_settings(ECARNET_REFERRALS_ENABLED=False, ECARNET_LAB_ENABLED=False)
    def test_a_switched_off_setting_keeps_the_feature_closed_even_in_pilot_3(self):
        self.set_level(3)
        self.assertTrue(feature_allowed("referrals"))
        self.assertFalse(feature_enabled("referrals"))
        features = self.client.get(ME).data["data"]["pilot"]["features"]
        self.assertNotIn("referrals", features)
        self.assertNotIn("laboratory", features)
        self.assertIn("billing", features)

    @override_settings(ECARNET_LAB_ENABLED=True)
    def test_laboratory_needs_pilot_3(self):
        from apps.care.pending_services import lab_enabled
        self.set_level(2)
        self.assertFalse(lab_enabled())
        self.set_level(3)
        self.assertTrue(lab_enabled())

    def test_server_closes_a_locked_feature(self):
        self.set_level(1)
        listing = self.client.get(VACCINATIONS)
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.json()["data"], [])
        self.assertEqual(listing.json()["locked"], "vaccinations")
        write = self.client.post(VACCINATIONS, {"name": "Fièvre jaune"}, format="json")
        self.assertEqual(write.status_code, 404)
        self.assertEqual(write.json()["code"], "feature_locked")
        banner = self.client.get("/api/v1/advertising/banner/")
        self.assertEqual(banner.status_code, 200)
        self.assertNotIn("locked", banner.json(), "les bannières sont du pilote 1 : jamais fermées par le niveau")
        self.assertEqual(self.client.get("/api/v1/patient/care/export/").status_code, 404)

    def test_raising_the_level_reopens_the_feature(self):
        self.set_level(1)
        self.assertEqual(self.client.get(VACCINATIONS).json().get("locked"), "vaccinations")
        self.set_level(2)
        response = self.client.get(VACCINATIONS)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("locked", response.json())

    def test_open_paths_are_untouched(self):
        self.set_level(1)
        self.assertEqual(self.client.get(ME).status_code, 200)
        self.assertNotEqual(self.client.get("/api/v1/patient/profile/").status_code, 404)

    def test_child_profile_and_delegation_are_forgotten_when_closed(self):
        self.set_level(1)
        request = SimpleNamespace(session={"active_patient_profile_id": "child", "active_delegation_id": "delegation"})
        _forget_closed_pilot_profiles(request)
        self.assertEqual(request.session, {})
        self.set_level(2)
        request = SimpleNamespace(session={"active_patient_profile_id": "child"})
        _forget_closed_pilot_profiles(request)
        self.assertEqual(request.session, {"active_patient_profile_id": "child"})


class PilotCatalogueTests(TestCase):
    def test_every_rule_points_to_a_known_feature(self):
        keys = {feature.key for feature in FEATURES}
        for rule in RULES:
            self.assertIn(rule.feature, keys, rule.pattern.pattern)

    def test_unknown_feature_is_an_error(self):
        with self.assertRaises(KeyError):
            feature_allowed("unknown")
