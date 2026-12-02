"""Clé temporaire relue par l'équipe dans la grille des établissements : verte tant qu'elle n'est pas utilisée, grise une fois que le
responsable a choisi son mot de passe, absente quand l'accès est révoqué ; jamais conservée pour un laboratoire interne."""
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.identity.models import AccountProfile
from apps.identity.temporary_password import TEMPORARY_PASSWORD_TTL, seal_temporary_password, temporary_key_for_staff, unseal_temporary_password

from .models import Establishment

User = get_user_model()
STAFF_URL = "/api/v1/establishments/startup/establishments/"
EMAIL = "responsable@clinique.test"
NEW_PASSWORD = "a-very-long-password-2026"


@override_settings(DEBUG=True)
class TemporaryKeyGridTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.staff = User.objects.create_user(username="staff@example.test", email="staff@example.test", password="staff-password", is_staff=True)
        self.client.force_authenticate(self.staff)
        created = self.client.post(STAFF_URL, {"name": "Clinique des Jardins", "responsible_email": EMAIL, "verification_confirmed": True}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.secret = created.data["data"]["temporary_password"]
        self.establishment = Establishment.objects.get()

    def key(self):
        item = self.client.get(STAFF_URL).data["data"]["items"][0]
        return item["access"]["state"], item["access"]["temporary_key"]

    def activate(self):
        client = APIClient()
        self.assertEqual(client.post("/api/v1/identity/login/", {"email": EMAIL, "password": self.secret}, format="json").status_code, 200)
        changed = client.post("/api/v1/identity/me/password/", {"current_password": self.secret, "new_password": NEW_PASSWORD, "first_name": "Amina", "last_name": "Koné"}, format="json")
        self.assertEqual(changed.status_code, 200, changed.data)

    def test_unused_key_is_green_and_can_be_read_back_again_and_again(self):
        for _ in range(2):
            self.assertEqual(self.key(), ("temporary_password", {"status": "unused", "value": self.secret}))

    def test_key_turns_grey_once_the_manager_chose_a_password_and_no_longer_logs_in(self):
        self.activate()
        state, key = self.key()
        self.assertEqual((state, key["status"]), ("activated", "used"))
        self.assertEqual(key["value"], self.secret, "la clé reste affichée, grise, pour savoir laquelle avait été remise")
        refused = APIClient().post("/api/v1/identity/login/", {"email": EMAIL, "password": self.secret}, format="json")
        self.assertEqual(refused.status_code, 400, "grise = morte : elle ne connecte plus")

    def test_expired_key_is_flagged_expired_not_green(self):
        AccountProfile.objects.filter(user__email=EMAIL).update(temporary_password_expires_at=timezone.now() - timedelta(minutes=1))
        self.assertEqual(self.key(), ("expired", {"status": "expired", "value": self.secret}))

    def test_reissue_replaces_the_key_shown_in_the_grid(self):
        again = self.client.post(f"/api/v1/establishments/startup/{self.establishment.id}/administrator-invitation/", {}, format="json")
        new_secret = again.data["data"]["temporary_password"]
        self.assertNotEqual(new_secret, self.secret)
        self.assertEqual(self.key()[1], {"status": "unused", "value": new_secret})

    def test_revoking_the_access_erases_the_stored_copy(self):
        revoked = self.client.post(f"/api/v1/establishments/startup/{self.establishment.id}/administrator-invitation/revoke/", {}, format="json")
        self.assertEqual(revoked.status_code, 200, revoked.data)
        self.assertEqual(self.key(), ("revoked", None))
        self.assertEqual(AccountProfile.objects.get(user__email=EMAIL).temporary_password_sealed, "")

    def test_an_account_without_a_stored_copy_shows_no_value(self):
        AccountProfile.objects.filter(user__email=EMAIL).update(temporary_password_sealed="")  # accès ouvert avant la mémorisation des clés
        self.assertEqual(self.key(), ("temporary_password", {"status": "unused", "value": None}))
        self.activate()
        self.assertEqual(self.key(), ("activated", None), "ni clé ni valeur à montrer pour un compte activé sans copie")

    def test_the_copy_is_encrypted_and_unreadable_with_another_secret_key(self):
        sealed = AccountProfile.objects.get(user__email=EMAIL).temporary_password_sealed
        self.assertNotIn(self.secret, sealed)
        self.assertEqual(unseal_temporary_password(sealed), self.secret)
        self.assertEqual(unseal_temporary_password("pas-un-jeton"), "")
        with override_settings(SECRET_KEY="une-autre-cle-secrete"):
            self.assertEqual(unseal_temporary_password(sealed), "", "SECRET_KEY changée : on n'affiche rien plutôt qu'une valeur fausse")

    def test_account_attached_without_a_temporary_password_has_no_key(self):
        other = User.objects.create_user(username="deja@clinique.test", email="deja@clinique.test", password="already-my-own-password-1")
        self.assertIsNone(temporary_key_for_staff(AccountProfile.objects.get_or_create(user=other)[0]))
        self.assertIsNone(temporary_key_for_staff(None))
        profile = AccountProfile.objects.get(user__email=EMAIL)
        profile.temporary_password_sealed = seal_temporary_password("Zz9x-Zz9x-Zz9x-Zz9x")
        profile.must_change_password = True
        profile.temporary_password_expires_at = timezone.now() + TEMPORARY_PASSWORD_TTL
        self.assertEqual(temporary_key_for_staff(profile)["status"], "unused")
