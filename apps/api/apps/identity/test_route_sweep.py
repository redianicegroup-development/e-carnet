"""Audit N5 : aucune route de l'API ne doit répondre 500, quelle que soit la méthode essayée.

Le balayage de l'audit du 17/12/2026 a trouvé quatre routes qui répondaient 500 à tout utilisateur connecté, parce qu'une même vue servait une route avec
`pk` et une route sans `pk` alors que ses méthodes n'avaient pas la même signature (TypeError). Ce test parcourt toutes les routes déclarées, avec un compte
patient connecté et des identifiants fictifs, et échoue sur toute réponse 5xx, sauf 503 (service volontairement non configuré : webhook, portail ops)."""
import re
import uuid

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import URLPattern, URLResolver, get_resolver
from rest_framework.test import APIClient

from apps.patients.models import PatientProfile

User = get_user_model()
CONVERTER = re.compile(r"<(?:(\w+):)?(\w+)>")
METHODS = ("get", "post", "patch", "put", "delete")


def _concrete(route):
    def fill(match):
        kind = match.group(1)
        if kind == "uuid":
            return str(uuid.uuid4())
        if kind == "int":
            return "1"
        return "x"
    return CONVERTER.sub(fill, route)


def _routes(patterns=None, prefix=""):
    patterns = get_resolver().url_patterns if patterns is None else patterns
    for pattern in patterns:
        route = str(pattern.pattern)
        if isinstance(pattern, URLResolver):
            if route.startswith("^") or "(?P" in route:
                continue
            yield from _routes(pattern.url_patterns, prefix + route)
        elif isinstance(pattern, URLPattern):
            if route.startswith("^") or "(?P" in route:
                continue
            yield "/" + prefix + route


@override_settings(ECARNET_TRUSTED_CONTACTS_ENABLED=True)
class NoRouteAnswersWithAServerErrorTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="sweep-patient", email="sweep@example.test", password="long-password-123")
        PatientProfile.objects.create(user=self.user, first_name="Balayage", last_name="Patient")
        self.client = APIClient(raise_request_exception=False)
        self.client.force_authenticate(self.user)

    def test_every_route_answers_below_500_with_a_connected_patient(self):
        paths = sorted({_concrete(route) for route in _routes()})
        self.assertGreater(len(paths), 150, "le balayage ne voit pas les routes")
        failures = []
        for path in paths:
            if path.startswith("/api/v1/health/") or path.startswith("/api/v1/csrf/"):
                continue
            for method in METHODS:
                response = getattr(self.client, method)(path, {}, format="json") if method != "get" else self.client.get(path)
                if response.status_code >= 500 and response.status_code != 503:
                    failures.append(f"{method.upper()} {path} -> {response.status_code}")
        self.assertEqual(failures, [], "routes qui répondent 5xx : " + "; ".join(failures[:20]))
