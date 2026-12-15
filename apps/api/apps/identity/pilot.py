"""Pilotes de lancement : quelles fonctions l'application ouvre selon le niveau choisi dans la console (onglet « Pilotage »).

Pilote 1 — la consultation de bout en bout (carnet, pré-consultation, QR, consultation, ordonnance, sceau, historique des accès) et les bannières.
Pilote 2 — ajoute le suivi au quotidien et la famille (vaccins, rendez-vous, enfants, proches, rappels, mesures, export…).
Pilote 3 — toute l'application (labo, adressages, bris de glace, ouverture de dossier, facturation…).

Quatre garanties :
- le serveur refuse lui-même une fonction fermée (`PilotFeatureMiddleware`) : cacher un bouton ne suffirait pas ;
- le verrou est FERMÉ PAR DÉFAUT (audit A23) : une adresse de l'API qui n'a ni règle dans `RULES` ni mention dans `pilot_open_routes.py` est refusée
  (404 « feature_locked »), quel que soit le niveau. Une route oubliée ne s'ouvre donc plus toute seule ; le test `test_pilot_coverage.py` la signale en CI ;
- les interrupteurs légaux des settings gardent le dernier mot : une fonction n'est ouverte que si le pilote l'autorise ET que son
  interrupteur est allumé (`feature_enabled`) ;
- rien n'est supprimé : en remontant le niveau, les données réapparaissent.

Les écrans lisent la liste des fonctions ouvertes dans `/api/v1/identity/me/` (clé `pilot`) : un changement de niveau s'applique
à l'actualisation de la page ou à la prochaine connexion.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass

from django.conf import settings
from django.db import DatabaseError
from django.http import JsonResponse
from django.urls import Resolver404, resolve

from .pilot_open_routes import ALWAYS_OPEN_FAMILIES, ALWAYS_OPEN_ROUTES

LEVELS = (1, 2, 3)

LEVEL_TEXT = {
    1: {"title": "Pilote 1 — la consultation", "summary": "Le carnet, la pré-consultation, le QR, la consultation complète (compte-rendu, ordonnance, sceau), l’historique des accès et les bannières."},
    2: {"title": "Pilote 2 — le suivi et la famille", "summary": "Ajoute les vaccins, les rendez-vous, les carnets enfants, les proches de confiance, les rappels, les mesures et l’export."},
    3: {"title": "Pilote 3 — toute l’application", "summary": "Ajoute les laboratoires, les adressages, l’accès d’urgence, l’ouverture de dossier et la facturation."},
}


@dataclass(frozen=True)
class Feature:
    key: str
    level: int
    label: str
    spaces: str
    setting: str | None = None  # interrupteur des settings qui doit AUSSI être allumé


FEATURES: tuple[Feature, ...] = (
    Feature("vaccinations", 2, "Vaccins", "Patient · Professionnel"),
    Feature("appointments", 2, "Rendez-vous et agenda", "Patient · Professionnel · Établissement"),
    Feature("children", 2, "Carnets enfants", "Patient"),
    Feature("trusted_contacts", 2, "Proches de confiance", "Patient", "ECARNET_TRUSTED_CONTACTS_ENABLED"),
    Feature("emergency_card_public", 2, "Carte d’urgence publique", "Patient"),
    Feature("medication_reminders", 2, "Rappels de médicaments", "Patient"),
    Feature("measurements", 2, "Mesures et courbes", "Patient · Professionnel"),
    Feature("export", 2, "Export du carnet (Excel, PDF)", "Patient"),
    Feature("nearby_establishments", 2, "Établissements proches", "Patient · Professionnel · Établissement"),
    Feature("preconsultation_templates", 2, "Modèles de pré-consultation", "Établissement · Professionnel"),
    Feature("follow_up_plans", 3, "Plans de suivi", "Patient · Professionnel"),
    Feature("laboratory", 3, "Attente des résultats et laboratoires", "Professionnel · Établissement · Laboratoire", "ECARNET_LAB_ENABLED"),
    Feature("guest_mode", 3, "Mode invité", "Patient · Professionnel"),
    Feature("referrals", 3, "Adressages", "Patient · Professionnel · Établissement", "ECARNET_REFERRALS_ENABLED"),
    Feature("representation_transfer", 3, "Transfert du carnet à la majorité", "Patient"),
    Feature("access_summary", 3, "Récapitulatif périodique des accès", "Patient"),
    Feature("break_glass", 3, "Accès d’urgence (bris de glace)", "Professionnel · Établissement", "ECARNET_BREAK_GLASS_ENABLED"),
    Feature("record_opening", 3, "Ouverture de dossier par l’administrateur", "Établissement", "ECARNET_ESTABLISHMENT_ADMIN_CLINICAL_READ"),
    Feature("billing", 3, "Facturation", "Établissement"),
    Feature("ads", 1, "Bannières publicitaires", "Patient · Professionnel · Établissement · Laboratoire"),  # pilote 1 (05/12/2026) ; ADS_ENABLED garde le dernier mot
)
FEATURE_BY_KEY = {feature.key: feature for feature in FEATURES}

# ---------------------------------------------------------------------------------------------------------------------
# Niveau courant
# ---------------------------------------------------------------------------------------------------------------------
_memo: tuple[int, float] | None = None


def default_level() -> int:
    value = getattr(settings, "ECARNET_PILOT_LEVEL", 3)
    return value if value in LEVELS else 3


def clear_pilot_cache() -> None:
    global _memo
    _memo = None


def stored_pilot():
    """La ligne enregistrée par la console, ou None (table absente pendant une migration, ou aucun niveau encore choisi)."""
    from .models import PlatformPilot
    try:
        return PlatformPilot.objects.select_related("updated_by").filter(pk=1).first()
    except DatabaseError:
        return None


def current_level() -> int:
    global _memo
    ttl = getattr(settings, "ECARNET_PILOT_CACHE_SECONDS", 10)
    now = time.monotonic()
    if ttl > 0 and _memo is not None and now - _memo[1] < ttl:
        return _memo[0]
    row = stored_pilot()
    level = row.level if row is not None and row.level in LEVELS else default_level()
    _memo = (level, now)
    return level


def feature_allowed(key: str, level: int | None = None) -> bool:
    """Le PILOTE autorise-t-il la fonction ? (sans regarder l'interrupteur des settings)."""
    feature = FEATURE_BY_KEY.get(key)
    if feature is None:
        raise KeyError(f"Fonction de pilote inconnue : {key!r}")  # une faute de frappe ne doit rien ouvrir ni fermer en silence
    return (current_level() if level is None else level) >= feature.level


def setting_allows(feature: Feature) -> bool:
    return feature.setting is None or bool(getattr(settings, feature.setting, False))


def feature_enabled(key: str, level: int | None = None) -> bool:
    """Ouverte pour de bon : le pilote l'autorise ET son interrupteur des settings est allumé."""
    return feature_allowed(key, level) and setting_allows(FEATURE_BY_KEY[key])


def pilot_payload() -> dict:
    """Ce que reçoivent les écrans dans `/me` : le niveau et la liste des fonctions ouvertes."""
    level = current_level()
    return {"level": level, "features": [feature.key for feature in FEATURES if feature_enabled(feature.key, level)]}


# ---------------------------------------------------------------------------------------------------------------------
# Verrou côté serveur
# ---------------------------------------------------------------------------------------------------------------------
_MISSING = object()


@dataclass(frozen=True)
class Rule:
    pattern: re.Pattern
    feature: str
    empty: object = _MISSING  # lecture d'une LISTE : réponse vide (200) pour que les écrans qui la chargent en fond ne cassent pas

    @property
    def is_list(self) -> bool:
        return self.empty is not _MISSING


def _list(path: str, feature: str, empty: object = None) -> Rule:
    return Rule(re.compile(rf"^/api/v1/{path}$"), feature, [] if empty is None else empty)


def _all(path: str, feature: str) -> Rule:
    return Rule(re.compile(rf"^/api/v1/{path}"), feature)


_ID = r"[^/]+"
_NONE = ("none",)  # marqueur : la liste vide est `null` (bannière)

# Ordre : les lectures de liste d'abord (réponse vide), puis le reste du préfixe (404 « fonction fermée »).
# La lecture de liste ne vaut que pour GET/HEAD ; une écriture sur la même adresse tombe sur la règle de préfixe.
# Le laboratoire (attente des résultats, dépôts, espace labo) passe par `lab_enabled()`, qui consulte déjà le pilote.
RULES: tuple[Rule, ...] = (
    # P2 — vaccins
    _list("patient/care/vaccinations/", "vaccinations"),
    _all("patient/care/vaccinations/", "vaccinations"),
    _list(f"patient/care/professional/access-grants/{_ID}/vaccinations/", "vaccinations"),
    _all(f"patient/care/professional/access-grants/{_ID}/vaccinations/", "vaccinations"),
    # P2 — mesures et courbes
    _list("patient/care/measurements/", "measurements"),
    _all("patient/care/measurements/", "measurements"),
    _list(f"patient/care/professional/access-grants/{_ID}/measurements/", "measurements"),
    _all(f"patient/care/professional/access-grants/{_ID}/measurements/", "measurements"),
    # P2 — rappels de médicaments
    _list("patient/care/medication-reminders/", "medication_reminders"),
    _all("patient/care/medication-reminders/", "medication_reminders"),
    # P2 — rendez-vous et agenda (dont le bouton « RDV » de la consultation)
    _all("patient/care/appointments/options/", "appointments"),
    _list("patient/care/appointments/", "appointments"),
    _all("patient/care/appointments/", "appointments"),
    _list("patient/care/professional/appointments/", "appointments"),
    _all("patient/care/professional/appointments/", "appointments"),
    _all(f"patient/care/professional/access-grants/{_ID}/appointments/", "appointments"),
    _list(f"patient/care/establishment/{_ID}/appointments/", "appointments"),
    _all(f"patient/care/establishment/{_ID}/appointments/", "appointments"),
    # P2 — export du carnet
    _all("patient/care/export/", "export"),
    # P2 — modèles de pré-consultation (le patient retombe sur le modèle par défaut)
    _list("patient/care/patient/preconsultation-templates/", "preconsultation_templates"),
    _list(f"patient/care/establishments/{_ID}/preconsultation-templates/", "preconsultation_templates"),
    _all(f"patient/care/establishments/{_ID}/preconsultation-templates/", "preconsultation_templates"),
    _list("patient/care/professional/preconsultation-templates/pending/", "preconsultation_templates"),
    _all("patient/care/professional/preconsultation-templates/", "preconsultation_templates"),
    # P2 — carnets enfants (le transfert à la majorité est en P3, règles avant)
    _list("patient/representations/transfers/", "representation_transfer"),
    _list("patient/representations/transfers/review/", "representation_transfer"),
    _all("patient/representations/transfers/", "representation_transfer"),
    _list("patient/representations/", "children"),
    _all("patient/representations/", "children"),
    # P2 — proches de confiance
    _list("patient/delegations/", "trusted_contacts"),
    _list("patient/delegations/mine/", "trusted_contacts"),
    _all("patient/delegations/", "trusted_contacts"),
    # P2 — carte d'urgence publique (lecture par QR) ; la carte elle-même reste visible du patient
    _all("patient/emergency-card/qr/", "emergency_card_public"),
    # P2 — établissements proches (carte)
    _all("establishments/directory/", "nearby_establishments"),
    # P3 — plans de suivi
    _list("patient/care/follow-up-plans/", "follow_up_plans"),
    _all("patient/care/follow-up-plans/", "follow_up_plans"),
    _list("patient/care/professional/follow-up-plans/", "follow_up_plans"),
    _all("patient/care/professional/follow-up-plans/", "follow_up_plans"),
    # P3 — récapitulatif périodique des accès
    _all("patient/care/access-summary-preference/", "access_summary"),
    # P3 — mode invité
    _all("patient/care/guest-professional/", "guest_mode"),
    _list("patient/care/guest-consultations/", "guest_mode"),
    _all("patient/care/guest-consultations/", "guest_mode"),
    _list("patient/care/professional/guest-consultations/", "guest_mode"),
    _all("patient/care/professional/guest-consultations/", "guest_mode"),
    _all("patient/care/professional/guest-access/", "guest_mode"),
    _all(f"patient/care/professional/access-grants/{_ID}/guest-preconsultation/", "guest_mode"),
    # P3 — accès d'urgence (les écrans attendent un 404 quand il est fermé)
    _all("patient/care/professional/emergency-access/", "break_glass"),
    _all(f"patient/care/establishment/{_ID}/emergency-access/", "break_glass"),
    # P3 — adressages
    _all("patient/referrals/", "referrals"),
    _all(f"establishments/{_ID}/referrals/", "referrals"),
    _all("referrals/", "referrals"),
    # P3 — ouverture de dossier par l'administrateur d'établissement (ETA-09)
    _list(f"establishments/{_ID}/openings/", "record_opening"),
    _all(f"establishments/{_ID}/openings/", "record_opening"),
    _all(f"establishments/{_ID}/patients/{_ID}/openings/", "record_opening"),
    # P3 — facturation des établissements (la console du staff et le webhook restent ouverts)
    _all("billing/establishment/", "billing"),
    _all("billing/invoices/", "billing"),
    # P1 — bannières publicitaires des accueils (la gestion dans la console reste ouverte) ; ADS_ENABLED coupe la diffusion côté vue
    _list("advertising/banner/", "ads", _NONE),
    _all("advertising/banners/", "ads"),
)

LOCKED_MESSAGE = "Cette fonction n’est pas encore ouverte sur Mon E-Carnet."
UNCLASSIFIED_FEATURE = "unclassified"  # clé renvoyée pour une adresse que personne n'a classée (fermée par défaut)

# Les adresses déclarées « toujours ouvertes » (pilot_open_routes.py), une par route ; `{}` remplace un paramètre de l'adresse.
_OPEN_FAMILIES = tuple(ALWAYS_OPEN_FAMILIES)
_OPEN_STATIC = frozenset(route for route in ALWAYS_OPEN_ROUTES if "{}" not in route)  # sans paramètre : une simple comparaison de texte

OPEN, UNCLASSIFIED, UNKNOWN = "open", "unclassified", "unknown"


def unruled_verdict(path: str) -> str:
    """Pour une adresse que AUCUNE règle de `RULES` ne couvre : déclarée « toujours ouverte », non classée, ou inexistante.

    Les routes à paramètre sont reconnues par leur gabarit réel (celui que Django résout), pas par la forme du texte : une nouvelle route
    `establishments/nouveauté/` ne devient pas « ouverte » parce qu'elle ressemble à `establishments/{}/`. C'est le même gabarit que celui
    du test de couverture, donc la CI et le serveur décident pareil. Sans accès à la base."""
    if path.startswith(_OPEN_FAMILIES) or path in _OPEN_STATIC:
        return OPEN
    try:
        match = resolve(path)
    except Resolver404:
        return UNKNOWN
    template = re.sub(r"<[^>]+>", "{}", "/" + match.route)
    return OPEN if template in ALWAYS_OPEN_ROUTES else UNCLASSIFIED


def locked_response(rule: Rule, method: str):
    """Réponse du serveur pour une fonction fermée, ou None si la requête passe."""
    if rule.is_list and method in {"GET", "HEAD"}:
        return JsonResponse({"success": True, "data": None if rule.empty is _NONE else rule.empty, "locked": rule.feature})
    if rule.is_list:
        return None  # écriture sur l'adresse d'une liste : la règle de préfixe qui suit décide
    return JsonResponse({"success": False, "code": "feature_locked", "feature": rule.feature, "message": LOCKED_MESSAGE}, status=404)


def unclassified_response():
    return JsonResponse({"success": False, "code": "feature_locked", "feature": UNCLASSIFIED_FEATURE, "message": LOCKED_MESSAGE}, status=404)


class PilotFeatureMiddleware:
    """Ferme côté serveur les adresses des fonctions que le niveau de pilote n'ouvre pas.

    Fermé par défaut (audit A23) : une adresse existante qui n'a aucune règle et qui n'est pas déclarée « toujours ouverte »
    est refusée à tous les niveaux, jusqu'à ce que quelqu'un la classe (règle dans `RULES` ou mention dans `pilot_open_routes.py`).

    Le niveau n'est lu (une requête courte, gardée quelques secondes en mémoire) que pour les adresses du catalogue :
    les adresses toujours ouvertes ne paient qu'une comparaison de texte."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        if path.startswith("/api/v1/"):
            level = None
            matched = False
            for rule in RULES:
                if not rule.pattern.match(path):
                    continue
                matched = True
                if level is None:
                    level = current_level()
                if feature_allowed(rule.feature, level):
                    break  # la fonction est ouverte par le pilote : la vue applique ses propres règles (interrupteurs, droits)
                response = locked_response(rule, request.method)
                if response is not None:
                    return response
            if not matched and unruled_verdict(path) == UNCLASSIFIED:
                return unclassified_response()  # une adresse inexistante garde le 404 ordinaire de Django
        return self.get_response(request)
