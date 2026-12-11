"""Vérifications de démarrage propres à Mon E-Carnet (audit A09)."""
from django.conf import settings
from django.core.checks import Tags, Warning, register


@register(Tags.security)
def admin_path_is_not_the_default(app_configs, **kwargs):
    """La console d'administration reste sur /admin/ tant que DJANGO_ADMIN_PATH n'est pas posé : l'adresse la plus attaquée."""
    if not settings.DEBUG and settings.ADMIN_URL == "admin/":
        return [Warning(
            "La console d'administration est sur le chemin par défaut /admin/.",
            hint="Définissez DJANGO_ADMIN_PATH avec un chemin non évident (ex. un mot long tiré au hasard, terminé par « / »).",
            id="ecarnet.W001",
        )]
    return []
