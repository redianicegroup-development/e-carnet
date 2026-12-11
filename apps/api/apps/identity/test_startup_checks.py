"""Audit A09 : la console d'administration ne doit pas rester sur l'adresse la plus attaquée."""
from django.test import SimpleTestCase, override_settings

from .checks import admin_path_is_not_the_default


class AdminPathCheckTests(SimpleTestCase):
    @override_settings(DEBUG=False, ADMIN_URL="admin/")
    def test_the_default_admin_path_in_production_raises_a_warning(self):
        warnings = admin_path_is_not_the_default(None)
        self.assertEqual([item.id for item in warnings], ["ecarnet.W001"])
        self.assertIn("DJANGO_ADMIN_PATH", warnings[0].hint)

    @override_settings(DEBUG=False, ADMIN_URL="gestion-7f3k9q2x/")
    def test_a_custom_admin_path_is_accepted(self):
        self.assertEqual(admin_path_is_not_the_default(None), [])

    @override_settings(DEBUG=True, ADMIN_URL="admin/")
    def test_local_development_is_left_alone(self):
        self.assertEqual(admin_path_is_not_the_default(None), [])
