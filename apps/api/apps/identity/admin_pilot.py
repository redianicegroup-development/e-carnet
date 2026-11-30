"""Onglet « Pilotage » de la console : le superadministrateur choisit le niveau de pilote et l'enregistre.

GET   /api/v1/identity/admin/pilot/  → niveau courant, origine (console ou valeur de départ), catalogue des fonctions par niveau.
PATCH /api/v1/identity/admin/pilot/  {"level": 1|2|3} → enregistre le niveau ; journalisé. Les écrans suivent à l'actualisation
de la page ou à la prochaine connexion ; le serveur ferme les fonctions tout de suite (au plus quelques secondes par worker).
"""
from django.db import transaction
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import record_event

from .admin_views import IsSuperuserOnly
from .models import PlatformPilot
from .pilot import FEATURES, LEVEL_TEXT, LEVELS, clear_pilot_cache, current_level, default_level, setting_allows, stored_pilot


def _person(user):
    if user is None:
        return None
    name = " ".join(part for part in (user.first_name, user.last_name) if part).strip()
    return name or user.email or user.get_username()


def pilot_admin_payload():
    row = stored_pilot()
    level = current_level()
    return {
        "level": level,
        "source": "console" if row is not None else "default",
        "default_level": default_level(),
        "updated_at": row.updated_at.isoformat() if row is not None else None,
        "updated_by": _person(row.updated_by) if row is not None else None,
        "levels": [{"level": value, **LEVEL_TEXT[value], "open_count": sum(1 for feature in FEATURES if feature.level <= value)} for value in LEVELS],
        "features": [
            {
                "key": feature.key,
                "label": feature.label,
                "spaces": feature.spaces,
                "level": feature.level,
                "open": level >= feature.level and setting_allows(feature),
                # Le pilote l'ouvre mais l'interrupteur des settings est éteint : elle reste fermée.
                "blocked_by_setting": level >= feature.level and not setting_allows(feature),
            }
            for feature in FEATURES
        ],
    }


class AdminPilotView(APIView):
    permission_classes = [IsSuperuserOnly]

    def get(self, request):
        return Response({"success": True, "data": pilot_admin_payload()})

    @transaction.atomic
    def patch(self, request):
        raw = request.data.get("level")
        try:
            level = int(raw)
        except (TypeError, ValueError):
            level = None
        if level not in LEVELS:
            return Response({"success": False, "message": "Choisissez le pilote 1, 2 ou 3."}, status=400)
        previous = current_level()
        pilot, _ = PlatformPilot.objects.select_for_update().get_or_create(pk=1, defaults={"level": level, "updated_by": request.user})
        pilot.level = level
        pilot.updated_by = request.user
        pilot.save()
        clear_pilot_cache()
        if previous != level:
            record_event(
                event_type="admin.pilot.level_changed",
                actor=request.user,
                actor_role="ecarnet_staff",
                metadata={"action": "pilot_level_changed", "scope": f"pilote-{level}", "status": f"pilote-{previous}→pilote-{level}"},
            )
        return Response({"success": True, "data": pilot_admin_payload()})
