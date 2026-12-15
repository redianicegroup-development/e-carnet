"""Audit A23 : le verrou du pilote est « ouvert par défaut ». Une route oubliée dans `pilot.RULES` reste accessible dès le niveau 1, sans qu'aucun test ne le signale.

Ce test parcourt TOUTES les routes de l'API et exige, pour chacune, soit une règle de pilote, soit une mention explicite « toujours ouverte » dans
`pilot_open_routes.py`. Ajouter une route sans y penser fait échouer ce test, avec la liste des routes à classer."""
import itertools
import re
from uuid import uuid4

from django.test import SimpleTestCase
from django.urls import Resolver404, URLResolver, get_resolver, resolve

from .pilot import OPEN, RULES, UNCLASSIFIED, unruled_verdict
from .pilot_open_routes import ALWAYS_OPEN_FAMILIES, ALWAYS_OPEN_ROUTES

API_PREFIX = "/api/v1/"


def api_route_templates():
    """Toutes les adresses de l'API, paramètres remplacés par `{}`."""
    found = set()

    def walk(patterns, prefix):
        for entry in patterns:
            text = prefix + str(entry.pattern)
            if isinstance(entry, URLResolver):
                walk(entry.url_patterns, text)
            else:
                found.add(text)

    walk(get_resolver().url_patterns, "/")
    return {re.sub(r"<[^>]+>", "{}", route) for route in found if route.startswith(API_PREFIX)}


def has_pilot_rule(template):
    concrete = template.replace("{}", "x")
    return any(rule.pattern.match(concrete) for rule in RULES)


def is_declared_open(template):
    return template in ALWAYS_OPEN_ROUTES or template.startswith(tuple(ALWAYS_OPEN_FAMILIES))


def unclassified(templates):
    return sorted(route for route in templates if not has_pilot_rule(route) and not is_declared_open(route))


class PilotCoverageTests(SimpleTestCase):
    def test_every_api_route_has_a_pilot_rule_or_an_explicit_always_open_mention(self):
        missing = unclassified(api_route_templates())
        self.assertEqual(
            missing, [],
            "Routes sans règle de pilote ni mention « toujours ouverte ». Créez la règle dans identity/pilot.py (RULES) si la fonction n'est pas prête, "
            "ou ajoutez la route à identity/pilot_open_routes.py avec sa raison :\n" + "\n".join(missing),
        )

    def test_the_always_open_list_has_no_stale_or_redundant_entry(self):
        templates = api_route_templates()
        self.assertEqual(sorted(ALWAYS_OPEN_ROUTES - templates), [], "Routes déclarées ouvertes mais qui n'existent plus : retirez-les.")
        self.assertEqual(sorted(route for route in ALWAYS_OPEN_ROUTES if has_pilot_rule(route)), [], "Routes déclarées ouvertes alors qu'une règle de pilote les couvre : retirez-les.")

    def test_every_always_open_family_still_matches_a_route(self):
        templates = api_route_templates()
        for family in ALWAYS_OPEN_FAMILIES:
            self.assertTrue(any(route.startswith(family) for route in templates), f"Famille sans route : {family}")

    def test_the_detector_flags_a_new_route_nobody_classified(self):
        self.assertEqual(unclassified({"/api/v1/patient/care/une-nouvelle-fonction-oubliee/"}), ["/api/v1/patient/care/une-nouvelle-fonction-oubliee/"])
        self.assertEqual(unclassified({"/api/v1/patient/care/vaccinations/{}/"}), [])  # couverte par la règle « vaccinations »
        self.assertEqual(unclassified({"/api/v1/identity/login/"}), [])  # famille toujours ouverte


def real_paths(template):
    """Adresses réelles de ce gabarit : chaque `{}` reçoit un uuid ou un entier, selon le convertisseur de la route. Seules celles qui se résolvent vers CE gabarit sont gardées."""
    for values in itertools.product((str(uuid4()), "1"), repeat=template.count("{}")):
        path = template
        for value in values:
            path = path.replace("{}", value, 1)
        try:
            match = resolve(path)
        except Resolver404:
            continue
        if re.sub(r"<[^>]+>", "{}", "/" + match.route) == template:
            yield path


class ServerAgreesWithCITests(SimpleTestCase):
    """Le serveur (`pilot.unruled_verdict`) et la CI (ce fichier) doivent décider pareil, sinon un test vert cacherait une route fermée en production."""

    def test_every_route_resolves_and_gets_the_same_verdict_on_the_server_and_in_ci(self):
        for template in sorted(api_route_templates()):
            paths = list(real_paths(template))
            self.assertTrue(paths, f"aucune adresse réelle ne se résout vers {template}")
            for path in paths[:1]:
                ruled = any(rule.pattern.match(path) for rule in RULES)
                self.assertEqual(ruled, has_pilot_rule(template), f"règle de pilote : serveur et CI divergent pour {template}")
                if not ruled:
                    expected = OPEN if is_declared_open(template) else UNCLASSIFIED
                    self.assertEqual(unruled_verdict(path), expected, f"verdict : serveur et CI divergent pour {template}")

    def test_no_real_route_is_closed_by_default_today(self):
        closed = sorted(template for template in api_route_templates() if not has_pilot_rule(template) and not is_declared_open(template))
        self.assertEqual(closed, [], "Ces routes seraient refusées par le serveur (fermé par défaut) : classez-les dans pilot.RULES ou pilot_open_routes.py.")
