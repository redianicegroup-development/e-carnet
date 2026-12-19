"""Audit N4 : un tiers ne peut plus empêcher un titulaire de se connecter.

Le verrou ne compte que les ÉCHECS, d'abord par couple (adresse, IP), puis par adresse seule avec un plafond plus haut
qui n'écarte que les appareils non reconnus (cookie signé posé après une connexion réussie).
"""
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

User = get_user_model()
PASSWORD = "a-long-local-password-1"
OWNER = "titulaire@example.test"
URL = "/api/v1/identity/login/"
CACHE = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "login-limiter-tests"}}


def attempt(client, email, password, ip):
    return client.post(URL, {"email": email, "password": password}, format="json", REMOTE_ADDR=ip)


@override_settings(CACHES=CACHE)
class LoginFailureLimiterTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user(username=OWNER, email=OWNER, password=PASSWORD)
        self.client = APIClient()

    def wrong(self, times, ip, email=OWNER, client=None):
        client = client or self.client
        return [attempt(client, email, "mauvais-mot-de-passe", ip).status_code for _ in range(times)]

    def test_a_third_party_cannot_lock_the_owner_out_from_another_address(self):
        self.assertEqual(set(self.wrong(8, "10.0.0.1")), {400})
        response = attempt(APIClient(), OWNER, PASSWORD, "10.0.0.2")
        self.assertEqual(response.status_code, 200, response.content)

    def test_the_pair_lock_holds_for_the_address_that_keeps_failing(self):
        self.wrong(8, "10.0.0.1")
        self.assertEqual(attempt(self.client, OWNER, PASSWORD, "10.0.0.1").status_code, 429)

    def test_successful_logins_do_not_count(self):
        statuses = [attempt(APIClient(), OWNER, PASSWORD, "10.0.0.3").status_code for _ in range(12)]
        self.assertEqual(set(statuses), {200})

    def test_a_success_resets_the_counters(self):
        self.wrong(5, "10.0.0.4")
        self.assertEqual(attempt(self.client, OWNER, PASSWORD, "10.0.0.4").status_code, 200)
        self.assertEqual(set(self.wrong(8, "10.0.0.4", client=APIClient())), {400})
        self.assertEqual(attempt(APIClient(), OWNER, PASSWORD, "10.0.0.4").status_code, 429)

    def test_unknown_addresses_are_counted_the_same_way(self):
        # Pas d'oracle : une adresse sans compte se verrouille au même rythme et avec la même réponse qu'un compte réel.
        known = self.wrong(9, "10.0.0.5")
        unknown = self.wrong(9, "10.0.0.6", email="inconnu@example.test")
        self.assertEqual(known, unknown)
        self.assertEqual(known[-1], 429)

    def test_a_distributed_attack_is_slowed_for_unrecognised_devices_only(self):
        usual = APIClient()
        self.assertEqual(attempt(usual, OWNER, PASSWORD, "10.1.1.1").status_code, 200)
        device = usual.cookies.get("ecarnet_device")
        self.assertIsNotNone(device, "la connexion réussie pose le cookie d'appareil")
        for index in range(30):
            attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.2.{index // 200}.{index % 200 + 1}")
        stranger = attempt(APIClient(), OWNER, PASSWORD, "10.9.9.9")
        self.assertEqual(stranger.status_code, 429)
        known_device = APIClient()
        known_device.cookies["ecarnet_device"] = device.value
        self.assertEqual(attempt(known_device, OWNER, PASSWORD, "10.9.9.10").status_code, 200)

    def test_the_device_cookie_of_another_account_does_not_help(self):
        other = User.objects.create_user(username="autre@example.test", email="autre@example.test", password=PASSWORD)
        other_client = APIClient()
        self.assertEqual(attempt(other_client, other.email, PASSWORD, "10.1.1.2").status_code, 200)
        foreign = other_client.cookies["ecarnet_device"].value
        for index in range(30):
            attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.3.0.{index + 1}")
        client = APIClient()
        client.cookies["ecarnet_device"] = foreign
        self.assertEqual(attempt(client, OWNER, PASSWORD, "10.9.9.11").status_code, 429)

    def test_logging_out_everywhere_revokes_the_device_cookie(self):
        usual = APIClient()
        attempt(usual, OWNER, PASSWORD, "10.1.1.3")
        device = usual.cookies["ecarnet_device"].value
        self.assertEqual(usual.post("/api/v1/identity/logout-all/", format="json").status_code, 200)
        for index in range(30):
            attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.4.0.{index + 1}")
        revoked = APIClient()
        revoked.cookies["ecarnet_device"] = device
        self.assertEqual(attempt(revoked, OWNER, PASSWORD, "10.9.9.12").status_code, 429)

    def test_a_password_change_revokes_the_device_cookie(self):
        usual = APIClient()
        attempt(usual, OWNER, PASSWORD, "10.1.1.4")
        device = usual.cookies["ecarnet_device"].value
        self.owner.set_password("un-autre-mot-de-passe-2")
        self.owner.save()
        for index in range(30):
            attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.5.0.{index + 1}")
        client = APIClient()
        client.cookies["ecarnet_device"] = device
        self.assertEqual(attempt(client, OWNER, "un-autre-mot-de-passe-2", "10.9.9.13").status_code, 429)

    def test_the_device_cookie_attributes(self):
        client = APIClient()
        attempt(client, OWNER, PASSWORD, "10.1.1.5")
        morsel = client.cookies["ecarnet_device"]
        self.assertTrue(morsel["httponly"])
        self.assertEqual(int(morsel["max-age"]), 90 * 24 * 3600)
        self.assertEqual(morsel["path"], "/")

    def test_a_forged_cookie_is_ignored(self):
        for index in range(30):
            attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.6.0.{index + 1}")
        client = APIClient()
        client.cookies["ecarnet_device"] = "n-importe-quoi:1:abc"
        self.assertEqual(attempt(client, OWNER, PASSWORD, "10.9.9.14").status_code, 429)

    @override_settings(ECARNET_LOGIN_LIMITER="legacy")
    def test_the_legacy_setting_restores_the_old_counter(self):
        statuses = [attempt(APIClient(), OWNER, "mauvais-mot-de-passe", f"10.7.0.{i + 1}").status_code for i in range(10)]
        self.assertIn(429, statuses[:9])
        self.assertNotIn("ecarnet_device", attempt(APIClient(), "autre-legacy@example.test", "x", "10.7.1.1").cookies)

    @override_settings(ECARNET_RATE_LOGIN_FAIL_PAIR="2/15m")
    def test_the_thresholds_come_from_settings(self):
        self.wrong(2, "10.8.0.1")
        self.assertEqual(attempt(self.client, OWNER, PASSWORD, "10.8.0.1").status_code, 429)
