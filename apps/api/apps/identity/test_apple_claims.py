"""Audit A20 : un jeton Apple valide pour une autre application, expiré ou rejoué ne doit pas ouvrir une session."""
from django.test import SimpleTestCase

from .apple_claims import APPLE_ISSUER, AppleClaimsError, check_apple_claims

CLIENT = "ci.example.ecarnet.web"
NONCE = "n0nce-de-cette-connexion"
NOW = 1_800_000_000


def claims(**changes):
    base = {"iss": APPLE_ISSUER, "aud": CLIENT, "sub": "001234.abcdef", "exp": NOW + 600, "nonce": NONCE, "email": "awa@example.test"}
    base.update(changes)
    return {key: value for key, value in base.items() if value is not None}


class AppleClaimsTests(SimpleTestCase):
    def accepts(self, **changes):
        check_apple_claims(claims(**changes), CLIENT, NONCE, now=NOW)

    def refuses(self, expected, **changes):
        with self.assertRaisesMessage(AppleClaimsError, expected):
            check_apple_claims(claims(**changes), CLIENT, NONCE, now=NOW)

    def test_a_token_made_for_this_application_and_this_login_is_accepted(self):
        self.accepts()
        self.accepts(aud=[CLIENT, "autre.application"])  # audience en liste

    def test_a_token_issued_for_another_application_is_refused(self):
        self.refuses("pas été émis pour cette application", aud="com.autre.application")
        self.refuses("pas été émis pour cette application", aud=None)
        self.refuses("pas été émis pour cette application", aud=["a", "b"])

    def test_a_token_from_another_issuer_is_refused(self):
        self.refuses("Émetteur", iss="https://accounts.evil.example")
        self.refuses("Émetteur", iss=None)

    def test_an_expired_or_undated_token_is_refused(self):
        self.refuses("expiré", exp=NOW - 1)
        self.refuses("expiré", exp=NOW)
        self.refuses("expiré", exp=None)
        self.refuses("expiré", exp="demain")
        self.refuses("expiré", exp=True)

    def test_a_replayed_token_with_another_nonce_is_refused(self):
        self.refuses("nonce du jeton Apple ne correspond pas", nonce="nonce-d-une-autre-connexion")
        self.refuses("nonce du jeton Apple ne correspond pas", nonce=None)

    def test_a_token_without_subject_is_refused(self):
        self.refuses("sans identifiant", sub="")
        self.refuses("sans identifiant", sub=None)

    def test_missing_configuration_or_nonce_refuses_everything(self):
        with self.assertRaisesMessage(AppleClaimsError, "Identifiant client"):
            check_apple_claims(claims(), "", NONCE, now=NOW)
        with self.assertRaisesMessage(AppleClaimsError, "nonce de cette connexion est absent"):
            check_apple_claims(claims(), CLIENT, "", now=NOW)
