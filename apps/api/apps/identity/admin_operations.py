import os
import time
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import AuditEvent
from apps.audit.services import record_event
from .ops_portal import IsOpsPortal, OpsPortalAuthentication
from .models import OperationalIncident

# Démarrage du processus : sert à l'indicateur « en ligne depuis » (par processus, donc remis à zéro à chaque redéploiement).
_STARTED_AT = time.monotonic()
LATENCY_KEY = "ecarnet:operations:db-latency"
LATENCY_SAMPLES = 30


class AdminOperationsSummaryView(APIView):
    """Résumé technique sans contenu médical, destiné à la console opérations."""

    authentication_classes = [OpsPortalAuthentication]
    permission_classes = [IsOpsPortal]

    @staticmethod
    def _check_database():
        started = time.perf_counter()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
            return {"status": "ok", "duration_ms": round((time.perf_counter() - started) * 1000, 1), "vendor": connection.vendor}
        except Exception as exc:  # noqa: BLE001 - la réponse ne révèle que le type d'échec
            return {"status": "error", "duration_ms": round((time.perf_counter() - started) * 1000, 1), "error": exc.__class__.__name__}

    @staticmethod
    def _check_cache():
        key = "ecarnet:operations:health-check"
        try:
            cache.set(key, "ok", timeout=30)
            return {"status": "ok" if cache.get(key) == "ok" else "error", "backend": cache.__class__.__name__}
        except Exception as exc:  # noqa: BLE001 - ne pas exposer le message du backend
            return {"status": "error", "backend": cache.__class__.__name__, "error": exc.__class__.__name__}

    @staticmethod
    def _check_media():
        media_root = str(getattr(settings, "MEDIA_ROOT", ""))
        if not media_root:
            return {"status": "not_configured"}
        exists = os.path.isdir(media_root)
        writable = os.access(media_root, os.W_OK) if exists else False
        return {"status": "ok" if exists and writable else "warning", "configured": True, "directory_exists": exists, "writable": writable}

    @staticmethod
    def _latency_history(now, database):
        """Dernières lectures de la latence de la base (30 au plus, gardées 6 h dans le cache). Une lecture en erreur n'est pas enregistrée.
        Le cache est propre à chaque processus : l'historique reflète ce que CE processus a mesuré, il ne prétend pas être une courbe globale."""
        try:
            history = list(cache.get(LATENCY_KEY) or [])
            if database.get("status") == "ok" and database.get("duration_ms") is not None:
                history = [*history, {"at": now.isoformat(), "ms": database["duration_ms"]}][-LATENCY_SAMPLES:]
                cache.set(LATENCY_KEY, history, timeout=6 * 3600)
            return history
        except Exception:  # noqa: BLE001 - un cache en panne ne doit pas empêcher d'afficher le reste
            return []

    @staticmethod
    def _pending_migrations():
        """Nombre de migrations de base de données pas encore appliquées ; None si la lecture est impossible (jamais un zéro inventé)."""
        try:
            executor = MigrationExecutor(connection)
            return len(executor.migration_plan(executor.loader.graph.leaf_nodes()))
        except Exception:  # noqa: BLE001
            return None

    @classmethod
    def _metrics(cls, now, database):
        """Indicateurs agrégés, sans aucun contenu médical ni donnée personnelle : des comptes et des durées."""
        day = now - timedelta(hours=24)
        incidents = OperationalIncident.objects
        users = get_user_model().objects
        return {
            "uptime_seconds": int(time.monotonic() - _STARTED_AT),
            "pending_migrations": cls._pending_migrations(),
            "latency_history": cls._latency_history(now, database),
            "incidents": {
                "open": incidents.filter(status="open").count(),
                "acknowledged": incidents.filter(status="acknowledged").count(),
                "resolved_7d": incidents.filter(status="resolved", resolved_at__gte=now - timedelta(days=7)).count(),
            },
            "accounts_total": users.count(),
            "accounts_active_24h": users.filter(last_login__gte=day).count(),
            "audit_events_24h": AuditEvent.objects.filter(created_at__gte=day).count(),
        }

    @staticmethod
    def _incident_payload(incident):
        return {
            "id": str(incident.id), "incident_key": incident.incident_key, "severity": incident.severity,
            "category": incident.category, "status": incident.status, "summary": incident.summary,
            "first_seen_at": incident.first_seen_at.isoformat(), "last_seen_at": incident.last_seen_at.isoformat(),
            "acknowledged_at": incident.acknowledged_at.isoformat() if incident.acknowledged_at else None,
            "resolved_at": incident.resolved_at.isoformat() if incident.resolved_at else None,
            "resolution_note": incident.resolution_note,
        }

    def get(self, request):
        now = timezone.now()
        database = self._check_database()
        health_cache = self._check_cache()
        media = self._check_media()
        components = {"database": database, "cache": health_cache, "media": media}
        status = "ok"
        if database["status"] == "error":
            status = "error"
        elif any(item["status"] in {"error", "warning"} for item in components.values()):
            status = "warning"
        incidents = [self._incident_payload(item) for item in OperationalIncident.objects.filter(status__in=("open", "acknowledged"))[:100]]
        return Response({"success": True, "data": {
            "generated_at": now.isoformat(), "status": status,
            "environment": getattr(settings, "ECARNET_ENVIRONMENT", "") or ("debug" if settings.DEBUG else "production"),
            "version": os.environ.get("ECARNET_RELEASE_VERSION", "non définie"),
            "components": components, "incidents": incidents, "metrics": self._metrics(now, database),
            "configuration": {
                "ops_portal_configured": True,
                "smtp_configured": bool(getattr(settings, "EMAIL_HOST", "")) and getattr(settings, "EMAIL_BACKEND", "").endswith("smtp.EmailBackend"),
                "database_configured": bool(os.environ.get("DATABASE_URL")),
                "external_monitoring_url_configured": bool(os.environ.get("ECARNET_MONITOR_BASE_URL")),
            },
            "limitations": [
                "Le résumé local ne remplace pas une sonde externe lorsque l'API est indisponible.",
                "Les métriques p95, 5xx, stockage Hodi et sauvegardes nécessitent une intégration de monitoring externe.",
                "Aucun contenu médical, corps de requête ou secret n'est renvoyé.",
            ],
        }})


class AdminOperationsIncidentView(APIView):
    authentication_classes = [OpsPortalAuthentication]
    permission_classes = [IsOpsPortal]

    def patch(self, request, incident_id):
        incident = get_object_or_404(OperationalIncident, pk=incident_id)
        action = request.data.get("action")
        if incident.status == "resolved" and action in {"acknowledge", "resolve"}:
            return Response({"success": False, "message": "Cet incident est déjà résolu."}, status=409)
        if action == "acknowledge" and incident.status == "acknowledged":
            return Response({"success": True, "data": AdminOperationsSummaryView._incident_payload(incident)})
        if action == "acknowledge":
            incident.status = "acknowledged"
            incident.acknowledged_at = timezone.now()
            incident.acknowledged_by = None
            incident.save(update_fields=("status", "acknowledged_at", "acknowledged_by", "last_seen_at"))
            record_event(event_type="operations.incident.acknowledged", actor=None, actor_role="ops_portal", metadata={"incident_key": incident.incident_key, "category": incident.category, "severity": incident.severity, "status": incident.status})
        elif action == "resolve":
            note = request.data.get("resolution_note", "")
            if not isinstance(note, str) or len(note.strip()) > 500:
                return Response({"success": False, "message": "La note de résolution est invalide."}, status=400)
            incident.status = "resolved"
            incident.resolved_at = timezone.now()
            incident.resolution_note = note.strip()
            incident.save(update_fields=("status", "resolved_at", "resolution_note", "last_seen_at"))
            record_event(event_type="operations.incident.resolved", actor=None, actor_role="ops_portal", metadata={"incident_key": incident.incident_key, "category": incident.category, "severity": incident.severity, "status": incident.status})
        else:
            return Response({"success": False, "message": "Action d’incident inconnue."}, status=400)
        return Response({"success": True, "data": AdminOperationsSummaryView._incident_payload(incident)})
