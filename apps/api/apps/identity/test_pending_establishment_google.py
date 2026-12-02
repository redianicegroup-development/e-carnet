"""Activation d'un accès établissement ouvert par l'équipe avec Google : même adresse confirmée par Google → l'identité est rattachée,
la personne choisit son mot de passe (sans saisir le mot de passe temporaire) puis remplit sa fiche. Tout autre compte existant garde
la règle d'avant (se connecter d'abord, lier ensuite)."""
import os
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.audit.models import AuditEvent
from apps.establishments.models import Establishment

from .models import AccountContext, AccountProfile, AuthIdentity

User = get_user_model()
ENV = {"GOOGLE_CLIENT_ID": "test-client", "GOOGLE_CLIENT_SECRET": "test-secret"}
STAFF_URL = "/api/v1/establishments/startup/establishments/"
EMAIL = "responsable@clinique.test"
NEW_PASSWORD = "a-very-long-password-2026"
ME_URL = "/api/v1/identity/me/"
PASSWORD_URL = "/api/v1/identity/me/password/"


def google_profile(email=EMAIL, verified=True, sub="google-sub-1", first="", last=""):
    return {"id": sub, "email": email, "email_verified": verified, "name": f"{first} {last}".strip(), "first_name": first, "last_name": last, "avatar": ""}


@override_settings(WEB_ORIGIN="https://frontend.example.test", DEBUG=True)
@patch("apps.identity.oauth_views.http_json", return_value={"access_token": "temporary-access-token"})
class PendingEstablishmentGoogleTests(TestCase):
    def setUp(self):
        staff = User.objects.create_user(username="staff@example.test", email="staff@example.test", password="staff-password", is_staff=True)
        admin_client = APIClient()
        admin_client.force_authenticate(staff)
        created = admin_client.post(STAFF_URL, {"name": "Clinique des Jardins", "responsible_email": EMAIL, "verification_confirmed": True}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.secret = created.data["data"]["temporary_password"]
        self.user = User.objects.get(email=EMAIL)
        self.client = APIClient()

    def google_login(self, profile):
        session = self.client.session
        session["oauth_state_google"] = "valid-state"
        session["oauth_link_user_id"] = ""
        session["oauth_next"] = "/etablissement"
        session.save()
        with patch.dict(os.environ, ENV), patch("apps.identity.oauth_views.external_profile", return_value=profile):
            return self.client.get("/api/v1/identity/oauth/google/callback/", {"state": "valid-state", "code": "temporary-oauth-code"})

    def test_same_verified_address_activates_the_pending_access_and_asks_for_a_password(self, _http):
        response = self.google_login(google_profile(first="Amina", last="Koné"))
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response["Location"], "https://frontend.example.test/connexion/nouveau-mot-de-passe", "pas de retour vers /etablissement : le mot de passe d'abord")
        self.assertTrue(AuthIdentity.objects.filter(user=self.user, provider="google").exists())
        self.assertEqual(User.objects.filter(email__iexact=EMAIL).count(), 1, "aucun second compte n'est créé")
        self.assertFalse(AccountContext.objects.filter(user=self.user, role="patient").exists(), "le compte reste un compte établissement")
        me = self.client.get(ME_URL)
        self.assertEqual(me.status_code, 200)
        self.assertTrue(me.data["data"]["must_change_password"])
        self.assertTrue(AuditEvent.objects.filter(event_type="establishment.administrator.external_login_claimed", establishment=Establishment.objects.get()).exists(), "visible dans le journal de la structure")

    def test_the_rest_of_the_api_stays_closed_until_the_password_is_chosen(self, _http):
        self.google_login(google_profile())
        blocked = self.client.get(f"/api/v1/establishments/{Establishment.objects.get().id}/profile/")
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.json()["code"], "password_change_required")

    def test_new_password_and_confirmation_replace_the_temporary_one_without_retyping_it(self, _http):
        self.google_login(google_profile(first="Amina", last="Koné"))
        changed = self.client.post(PASSWORD_URL, {"new_password": NEW_PASSWORD}, format="json")
        self.assertEqual(changed.status_code, 200, changed.data)
        self.assertFalse(AccountProfile.objects.get(user=self.user).must_change_password)
        self.assertEqual(Establishment.objects.get().responsible_name, "Amina Koné")
        # Le mot de passe temporaire est mort, le nouveau mot de passe ouvre la connexion e‑mail.
        self.assertEqual(APIClient().post("/api/v1/identity/login/", {"email": EMAIL, "password": self.secret}, format="json").status_code, 400)
        self.assertEqual(APIClient().post("/api/v1/identity/login/", {"email": EMAIL, "password": NEW_PASSWORD}, format="json").status_code, 200)

    def test_after_the_password_the_establishment_fills_its_profile_as_usual(self, _http):
        self.google_login(google_profile(first="Amina", last="Koné"))
        self.client.post(PASSWORD_URL, {"new_password": NEW_PASSWORD}, format="json")
        context = AccountContext.objects.get(user=self.user, role="establishment")
        self.assertFalse(context.onboarding_completed, "la fiche reste à remplir")
        fiche = self.client.patch(f"/api/v1/establishments/{Establishment.objects.get().id}/profile/", {"establishment_type": "Clinique", "city": "Abidjan", "phone": "+225 07 00 00 00 00"}, format="json")
        self.assertEqual(fiche.status_code, 200, fiche.data)
        context.refresh_from_db()
        self.assertTrue(context.onboarding_completed)

    def test_returning_with_google_before_choosing_a_password_goes_back_to_the_same_step(self, _http):
        self.google_login(google_profile())
        second = APIClient()
        self.client = second
        response = self.google_login(google_profile())
        self.assertEqual(response["Location"], "https://frontend.example.test/connexion/nouveau-mot-de-passe")
        self.assertEqual(AuthIdentity.objects.filter(user=self.user).count(), 1)
        # Google n'a donné aucun nom : l'écran les demande, mais jamais le mot de passe actuel (session Google fraîche).
        missing_names = second.post(PASSWORD_URL, {"new_password": NEW_PASSWORD}, format="json")
        self.assertEqual((missing_names.status_code, missing_names.data["code"]), (400, "names_required"))
        done = second.post(PASSWORD_URL, {"new_password": NEW_PASSWORD, "first_name": "Amina", "last_name": "Koné"}, format="json")
        self.assertEqual(done.status_code, 200, done.data)

    def test_unverified_google_address_is_refused_and_nothing_is_linked(self, _http):
        response = self.google_login(google_profile(verified=False))
        self.assertIn("status=error", response["Location"])
        self.assertFalse(AuthIdentity.objects.filter(user=self.user).exists())
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_expired_access_is_refused_with_a_clear_message(self, _http):
        AccountProfile.objects.filter(user=self.user).update(temporary_password_expires_at=timezone.now() - timedelta(minutes=1))
        response = self.google_login(google_profile())
        self.assertIn("status=error", response["Location"])
        self.assertIn("expir", response["Location"])
        self.assertFalse(AuthIdentity.objects.filter(user=self.user).exists())
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_revoked_access_cannot_be_claimed_with_google(self, _http):
        establishment = Establishment.objects.get()
        staff_client = APIClient()
        staff_client.force_authenticate(User.objects.get(email="staff@example.test"))
        self.assertEqual(staff_client.post(f"/api/v1/establishments/startup/{establishment.id}/administrator-invitation/revoke/", {}, format="json").status_code, 200)
        response = self.google_login(google_profile())
        self.assertIn("status=", response["Location"])
        self.assertFalse(AuthIdentity.objects.filter(user=self.user).exists())
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_an_activated_account_keeps_the_old_rule_connect_first_then_link(self, _http):
        session_client = APIClient()
        session_client.post("/api/v1/identity/login/", {"email": EMAIL, "password": self.secret}, format="json")
        session_client.post(PASSWORD_URL, {"current_password": self.secret, "new_password": NEW_PASSWORD, "first_name": "Amina", "last_name": "Koné"}, format="json")
        self.client = APIClient()
        response = self.google_login(google_profile())
        self.assertIn("status=conflict", response["Location"])
        self.assertFalse(AuthIdentity.objects.filter(user=self.user).exists())

    def test_a_patient_with_the_same_kind_of_pending_flag_is_not_claimable(self, _http):
        patient = User.objects.create_user(username="patient@example.test", email="patient@example.test", password="patient-password-2026")
        AccountContext.objects.create(user=patient, role="patient", is_active=True)
        AccountProfile.objects.create(user=patient, must_change_password=True)
        response = self.google_login(google_profile(email="patient@example.test", sub="google-sub-2"))
        self.assertIn("status=conflict", response["Location"])
        self.assertFalse(AuthIdentity.objects.filter(user=patient).exists())

    def test_unknown_address_still_creates_a_patient_account(self, _http):
        response = self.google_login(google_profile(email="nouveau@example.test", sub="google-sub-3", first="Awa", last="Traoré"))
        self.assertEqual(response.status_code, 302)
        created = User.objects.get(email="nouveau@example.test")
        self.assertTrue(AccountContext.objects.filter(user=created, role="patient").exists())
