"""Audit A17 : l'invitation de proche passe par un code à saisir (delegations/redeem/). Les anciennes vues « par jeton dans l'adresse » (aperçu public
et décision) n'étaient plus reliées à aucune route et renvoyaient l'adresse invitée en clair : elles sont supprimées, pas seulement durcies."""
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from . import delegation_views

User = get_user_model()


class RetiredDelegationInvitationViewsTests(SimpleTestCase):
    def test_the_token_in_the_url_views_no_longer_exist(self):
        self.assertFalse(hasattr(delegation_views, "DelegationInvitationPreviewView"))
        self.assertFalse(hasattr(delegation_views, "DelegationInvitationDecisionView"))

    def test_the_join_code_flow_is_still_there(self):
        for name in ("DelegationJoinCodeRedeemView", "PatientDelegationListCreateView", "MyDelegationsView", "SelectDelegationView"):
            self.assertTrue(hasattr(delegation_views, name), name)


@override_settings(ECARNET_TRUSTED_CONTACTS_ENABLED=True)
class NoPublicInvitationPreviewTests(TestCase):
    def test_no_public_url_answers_with_an_invited_address(self):
        anonymous = APIClient()
        for path in ("/api/v1/patient/delegations/invitation/?token=abc", "/api/v1/patient/delegations/preview/?token=abc", "/api/v1/patient/delegations/invitations/preview/?token=abc"):
            self.assertEqual(anonymous.get(path).status_code, 404, path)
