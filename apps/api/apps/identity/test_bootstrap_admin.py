import os
from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command, CommandError
from django.test import TestCase, override_settings


EMAIL = "initial-admin@example.test"
PASSWORD = "K8#rQ2!vM7@pX4$sL9&zT6"


@override_settings(AUTH_PASSWORD_VALIDATORS=[])
class BootstrapAdminCommandTests(TestCase):
    def test_startup_mode_skips_when_admin_is_not_configured(self):
        output = StringIO()
        with patch.dict(os.environ, {}, clear=True):
            call_command("bootstrap_admin", "--if-configured", stdout=output)
        self.assertIn("aucun bootstrap", output.getvalue())
        self.assertFalse(get_user_model().objects.exists())

    def test_requires_both_environment_variables(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(CommandError):
            call_command("bootstrap_admin")
        self.assertFalse(get_user_model().objects.exists())

    def test_rejects_password_shorter_than_twenty_characters(self):
        with patch.dict(os.environ, {"DJANGO_ADMIN_EMAIL": EMAIL, "DJANGO_ADMIN_PASSWORD": "Short-pass-123!"}), self.assertRaises(CommandError):
            call_command("bootstrap_admin")
        self.assertFalse(get_user_model().objects.exists())

    @override_settings(AUTH_PASSWORD_VALIDATORS=[{"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 30}}])
    def test_password_validator_error_is_explained_without_echoing_secret(self):
        secret = "Safe-random-secret-2026!"
        with patch.dict(os.environ, {"DJANGO_ADMIN_EMAIL": EMAIL, "DJANGO_ADMIN_PASSWORD": secret}):
            with self.assertRaises(CommandError) as captured:
                call_command("bootstrap_admin")
        self.assertIn("30", str(captured.exception))
        self.assertNotIn(secret, str(captured.exception))

    def test_creates_superuser_using_email_as_login(self):
        with patch.dict(os.environ, {"DJANGO_ADMIN_EMAIL": EMAIL, "DJANGO_ADMIN_PASSWORD": PASSWORD}):
            call_command("bootstrap_admin")
        user = get_user_model().objects.get(email=EMAIL)
        self.assertEqual(user.username, EMAIL)
        self.assertTrue(user.is_staff)
        self.assertTrue(user.is_superuser)
        self.assertTrue(user.check_password(PASSWORD))

    def test_never_promotes_existing_regular_account(self):
        User = get_user_model()
        User.objects.create_user(username=EMAIL, email=EMAIL, password="user-password")
        with patch.dict(os.environ, {"DJANGO_ADMIN_EMAIL": EMAIL, "DJANGO_ADMIN_PASSWORD": PASSWORD}), self.assertRaises(CommandError):
            call_command("bootstrap_admin")
        self.assertFalse(User.objects.get(email=EMAIL).is_superuser)


@override_settings(AUTH_PASSWORD_VALIDATORS=[])
class BootstrapAdminLogsTests(TestCase):
    """Audit A18 : l'adresse du superadmin ne doit jamais apparaître en clair dans les journaux de démarrage lus par l'hébergeur."""

    def run_bootstrap(self):
        output = StringIO()
        with patch.dict(os.environ, {"DJANGO_ADMIN_EMAIL": EMAIL, "DJANGO_ADMIN_PASSWORD": PASSWORD}, clear=True):
            call_command("bootstrap_admin", stdout=output)
        return output.getvalue()

    def test_creation_never_writes_the_full_address(self):
        message = self.run_bootstrap()
        self.assertIn("Superadmin créé", message)
        self.assertNotIn(EMAIL, message)
        self.assertIn("i***@example.test", message)
        self.assertNotIn("vercel.app", message)

    def test_the_restart_message_does_not_repeat_the_address(self):
        self.run_bootstrap()
        again = self.run_bootstrap()
        self.assertIn("existe déjà", again)
        self.assertNotIn(EMAIL, again)
        self.assertNotIn("example.test", again)
