"""Audit A07 (a, b) : ni la question de récupération ni le temps de réponse de la connexion ne révèlent qu'une adresse est inscrite."""
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from .models import AccountProfile
from .recovery import _DUMMY_HASH, PRESET_QUESTIONS

User = get_user_model()
LOGIN_URL = "/api/v1/identity/login/"
RECOVERY_SETUP_URL = "/api/v1/identity/me/recovery/"


class LoginTimingTests(TestCase):
    def test_an_unknown_email_spends_the_same_hashing_time_as_a_real_account(self):
        with mock.patch("apps.identity.recovery.check_password", return_value=False) as spent:
            response = APIClient().post(LOGIN_URL, {"email": "personne@example.test", "password": "mot-de-passe-quelconque-1"}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], "invalid_credentials")
        spent.assert_called_once_with("mot-de-passe-quelconque-1", _DUMMY_HASH)

    def test_a_real_account_does_not_pay_the_dummy_cost_twice(self):
        User.objects.create_user(username="reel@example.test", email="reel@example.test", password="le-vrai-mot-de-passe-1")
        with mock.patch("apps.identity.auth_views.spend_password_hash_time") as spent:
            response = APIClient().post(LOGIN_URL, {"email": "reel@example.test", "password": "un-mauvais-mot-de-passe-1"}, format="json")
        self.assertEqual(response.status_code, 400)
        spent.assert_not_called()

    def test_the_answer_for_an_unknown_email_and_a_wrong_password_is_identical(self):
        User.objects.create_user(username="reel2@example.test", email="reel2@example.test", password="le-vrai-mot-de-passe-1")
        unknown = APIClient().post(LOGIN_URL, {"email": "inconnu@example.test", "password": "x-mot-de-passe-9"}, format="json")
        wrong = APIClient().post(LOGIN_URL, {"email": "reel2@example.test", "password": "x-mot-de-passe-9"}, format="json")
        self.assertEqual((unknown.status_code, unknown.data["code"], unknown.data["message"]), (wrong.status_code, wrong.data["code"], wrong.data["message"]))


class RecoveryQuestionClosedListTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="liste@example.test", email="liste@example.test", password="le-vrai-mot-de-passe-1")
        AccountProfile.objects.get_or_create(user=self.user)
        self.owner = APIClient()
        self.owner.force_authenticate(self.user)

    def test_a_free_text_question_is_refused(self):
        response = self.owner.patch(RECOVERY_SETUP_URL, {"question": "Le prénom de mon premier chien ?", "answer": "Rex"}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(AccountProfile.objects.get(user=self.user).recovery_question, "")

    def test_each_proposed_question_is_accepted(self):
        for question in PRESET_QUESTIONS:
            with self.subTest(question=question):
                response = self.owner.patch(RECOVERY_SETUP_URL, {"question": question, "answer": "Ma réponse"}, format="json")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(AccountProfile.objects.get(user=self.user).recovery_question, question)


class ResetLegacyRecoveryQuestionsCommandTests(TestCase):
    def make(self, name, question):
        user = User.objects.create_user(username=f"{name}@example.test", email=f"{name}@example.test", password="le-vrai-mot-de-passe-1")
        AccountProfile.objects.update_or_create(user=user, defaults={"recovery_question": question, "recovery_answer_hash": "hash-de-test" if question else ""})
        return user

    def run_command(self, *args):
        out = StringIO()
        call_command("reset_legacy_recovery_questions", *args, stdout=out)
        return out.getvalue()

    def test_a_dry_run_changes_nothing(self):
        legacy = self.make("ancien", "Le prénom de mon premier chien ?")
        message = self.run_command()
        self.assertIn("1 compte(s)", message)
        self.assertEqual(AccountProfile.objects.get(user=legacy).recovery_question, "Le prénom de mon premier chien ?")

    def test_apply_clears_only_free_text_questions(self):
        legacy = self.make("ancien2", "Le prénom de mon premier chien ?")
        current = self.make("actuel", PRESET_QUESTIONS[0])
        never_set = self.make("vide", "")
        self.run_command("--apply")
        cleared = AccountProfile.objects.get(user=legacy)
        self.assertEqual((cleared.recovery_question, cleared.recovery_answer_hash), ("", ""))
        self.assertEqual(AccountProfile.objects.get(user=current).recovery_question, PRESET_QUESTIONS[0])
        self.assertEqual(AccountProfile.objects.get(user=never_set).recovery_question, "")
