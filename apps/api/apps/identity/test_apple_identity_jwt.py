"""Audit A20 : le jeton d'identité Apple est vérifié de bout en bout (signature, algorithme, dates, destinataire, nonce) avec joserfc.

`test_apple_claims.py` couvre le contrôle des déclarations seul. Ici, de vrais jetons sont signés avec une clé RSA de test et passent par
`external_profile`, exactement comme au retour d'Apple, avec la liste de clés publiques d'Apple simulée."""
import io
import json
import time
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase
from joserfc import jwt
from joserfc.errors import BadSignatureError, ExpiredTokenError, UnsupportedAlgorithmError
from joserfc.jwk import KeySet, OctKey, RSAKey

from . import oauth_views
from .apple_claims import APPLE_ISSUER, AppleClaimsError

CLIENT = "ci.example.ecarnet.web"
NONCE = "n0nce-de-cette-connexion"
SIGNING_KEY = RSAKey.generate_key(2048, parameters={"kid": "cle-apple-test"})
OTHER_KEY = RSAKey.generate_key(2048, parameters={"kid": "cle-apple-test"})  # même identifiant, autre clé : une signature qui ne correspond pas
APPLE_KEYS = KeySet([SIGNING_KEY]).as_dict(private=False)


def claims(**changes):
    base = {"iss": APPLE_ISSUER, "aud": CLIENT, "sub": "001234.abcdef", "exp": int(time.time()) + 600, "iat": int(time.time()) - 5,
            "nonce": NONCE, "email": "Awa@Example.test", "email_verified": "true"}
    base.update(changes)
    return {key: value for key, value in base.items() if value is not None}


def token(key=SIGNING_KEY, alg="RS256", **changes):
    return jwt.encode({"alg": alg, "kid": "cle-apple-test"}, claims(**changes), key, algorithms=[alg])


def apple_answers_with_its_keys(*_args, **_kwargs):
    response = io.BytesIO(json.dumps(APPLE_KEYS).encode("utf-8"))
    response.__enter__ = lambda self=response: self  # urlopen sert de gestionnaire de contexte
    return response


class AppleIdentityJwtTests(SimpleTestCase):
    def profile(self, id_token, client_id=CLIENT, nonce=NONCE):
        with mock.patch.object(oauth_views.urllib.request, "urlopen", side_effect=apple_answers_with_its_keys):
            return oauth_views.external_profile("apple", {"id_token": id_token}, client_id=client_id, nonce=nonce)

    def test_a_token_made_for_this_application_and_this_login_opens_the_profile(self):
        profile = self.profile(token())
        self.assertEqual(profile["id"], "001234.abcdef")
        self.assertEqual(profile["email"], "awa@example.test")
        self.assertTrue(profile["email_verified"])

    def test_a_token_issued_by_apple_for_another_application_is_refused(self):
        with self.assertRaisesMessage(AppleClaimsError, "pas été émis pour cette application"):
            self.profile(token(aud="com.autre.application"))

    def test_a_token_from_another_login_is_refused(self):
        with self.assertRaisesMessage(AppleClaimsError, "nonce"):
            self.profile(token(nonce="nonce-d-une-autre-connexion"))
        with self.assertRaisesMessage(AppleClaimsError, "nonce"):
            self.profile(token(nonce=None))

    def test_a_token_from_another_issuer_is_refused(self):
        with self.assertRaisesMessage(AppleClaimsError, "Émetteur"):
            self.profile(token(iss="https://accounts.example.test"))

    def test_an_expired_token_is_refused(self):
        with self.assertRaises(ExpiredTokenError):
            self.profile(token(exp=int(time.time()) - 3600))

    def test_a_token_not_signed_by_apple_is_refused(self):
        with self.assertRaises(BadSignatureError):
            self.profile(token(key=OTHER_KEY))

    def test_only_rs256_is_accepted(self):
        symmetric = OctKey.import_key("a" * 64)
        with self.assertRaises(UnsupportedAlgorithmError):
            self.profile(token(key=symmetric, alg="HS256"))

    def test_a_missing_identity_token_is_refused(self):
        with self.assertRaises(ValueError):
            oauth_views.external_profile("apple", {}, client_id=CLIENT, nonce=NONCE)

    def test_the_view_no_longer_depends_on_the_deprecated_authlib_jose_module(self):
        source = Path(oauth_views.__file__).read_text(encoding="utf-8")
        self.assertNotIn("authlib", source)
