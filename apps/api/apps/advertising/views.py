import os

from django.conf import settings
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import URLValidator
from django.db.models import F, Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import record_event
from apps.identity.admin_views import IsSuperuserOnly

from .images import BannerImageError, build_variants, still_frame
from .models import AdBanner, AdBannerDailyStat

BASE = "/api/v1/advertising/banners"
# Aperçus de la console : route d'administration à part. La route publique (BASE) suit le pilote (« ads » est ouvert dès le pilote 1)
# et l'interrupteur ADS_ENABLED ; l'administrateur doit pouvoir voir ses bannières préparées dans tous les cas.
ADMIN_BASE = "/api/v1/advertising/admin/banners"
HEAVY = ("image_desktop", "image_mobile")
MAX_SLIDES = 8  # bannières en rotation dans les espaces ; au-delà, les plus anciennement programmées attendent la fin d'une autre


def ads_enabled():
    """Diffusion publique activée par défaut ; ADS_ENABLED=false permet de la suspendre."""
    value = getattr(settings, "ADS_ENABLED", None)
    if value is None:
        value = os.environ.get("ADS_ENABLED", "")
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def fail(message, status=400):
    return Response({"success": False, "message": message}, status=status)


def parse_when(raw):
    value = parse_datetime(str(raw or ""))
    if value is not None and timezone.is_naive(value):
        value = timezone.make_aware(value)
    return value


def bump(banner, field):
    stat, _ = AdBannerDailyStat.objects.get_or_create(banner=banner, day=timezone.localdate())
    AdBannerDailyStat.objects.filter(pk=stat.pk).update(**{field: F(field) + 1})


def admin_row(banner, now, totals):
    impressions, clicks = totals.get(banner.id, (0, 0))
    return {
        "id": str(banner.id), "alt_text": banner.alt_text, "link_url": banner.link_url,
        "starts_at": banner.starts_at, "ends_at": banner.ends_at, "withdrawn_at": banner.withdrawn_at,
        "state": banner.state(now), "impressions": impressions, "clicks": clicks, "animated": banner.animated,
        "desktop_url": f"{ADMIN_BASE}/{banner.id}/image/desktop/", "mobile_url": f"{ADMIN_BASE}/{banner.id}/image/mobile/",
    }


def _float(raw, default=0.5):
    try:
        return min(1.0, max(0.0, float(raw)))
    except (TypeError, ValueError):
        return default


DEFAULT_ALT_TEXT = "Bannière sponsorisée"


class AdminBannerListCreateView(APIView):
    """Console d'administration → Bannières. Une image (ordinateur 7:1, et mobile 3:1 tiré de la même image), une image mobile facultative, une période, un bouton « Publier »."""
    permission_classes = [IsAuthenticated, IsSuperuserOnly]
    parser_classes = [MultiPartParser, FormParser]

    def get(self, request):
        now = timezone.now()
        banners = list(AdBanner.objects.defer(*HEAVY)[:100])
        totals = {row["banner_id"]: (row["i"] or 0, row["c"] or 0) for row in AdBannerDailyStat.objects.filter(banner__in=banners).values("banner_id").annotate(i=Sum("impressions"), c=Sum("clicks"))}
        return Response({"success": True, "data": {"ads_enabled": ads_enabled(), "items": [admin_row(banner, now, totals) for banner in banners]}})

    def post(self, request):
        upload = request.FILES.get("image")
        if upload is None:
            return fail("Importez l’image de la bannière.")
        # Le formulaire de la console n'envoie plus de texte alternatif : une bannière « Sponsorisé » reçoit un texte par défaut pour les lecteurs
        # d'écran. Un texte envoyé par un autre client reste accepté (3 à 200 caractères).
        alt_text = str(request.data.get("alt_text", "")).strip() or DEFAULT_ALT_TEXT
        if len(alt_text) < 3 or len(alt_text) > 200:
            return fail("Le texte alternatif doit compter de 3 à 200 caractères, ou rester vide.")
        link_url = str(request.data.get("link_url", "")).strip()
        if link_url:
            try:
                URLValidator(schemes=["https"])(link_url)
            except DjangoValidationError:
                return fail("Le lien doit être une adresse https:// valide, ou rester vide.")
        starts_at, ends_at = parse_when(request.data.get("starts_at")), parse_when(request.data.get("ends_at"))
        if starts_at is None or ends_at is None:
            return fail("Choisissez une date de début et une date de fin.")
        if ends_at <= starts_at:
            return fail("La date de fin doit suivre la date de début.")
        if ends_at <= timezone.now():
            return fail("La date de fin est déjà passée.")
        focus_x, focus_y = _float(request.data.get("focus_x")), _float(request.data.get("focus_y"))
        mobile_upload = request.FILES.get("image_mobile")  # facultative : sans elle, la version mobile est tirée de la même image
        try:
            variants = build_variants(upload.read(), focus_x, focus_y, mobile_upload.read() if mobile_upload is not None else None)
        except BannerImageError as error:
            return fail(str(error))
        banner = AdBanner.objects.create(alt_text=alt_text, link_url=link_url, starts_at=starts_at, ends_at=ends_at, image_desktop=variants["desktop"], image_mobile=variants["mobile"], animated=variants["animated"], focus_x=focus_x, focus_y=focus_y, created_by=request.user)
        record_event(event_type="advertising.banner_published", actor=request.user, actor_role="ecarnet_staff", metadata={"resource_type": "ad_banner", "resource_id": str(banner.id)})
        overlaps = AdBanner.objects.filter(withdrawn_at__isnull=True, starts_at__lt=ends_at, ends_at__gt=starts_at).exclude(pk=banner.pk).count()
        data = admin_row(banner, timezone.now(), {})
        data["overlaps"] = overlaps  # autres bannières à la même période : elles défilent ensemble dans les espaces.
        data["notice"] = variants["notice"]  # ex. GIF trop lourd pour rester animé : image fixe publiée.
        return Response({"success": True, "data": data}, status=201)


class AdminBannerWithdrawView(APIView):
    permission_classes = [IsAuthenticated, IsSuperuserOnly]

    def post(self, request, banner_id):
        banner = AdBanner.objects.defer(*HEAVY).filter(pk=banner_id).first()
        if banner is None:
            return fail("Bannière introuvable.", 404)
        if banner.withdrawn_at is None:
            banner.withdrawn_at = timezone.now()
            banner.save(update_fields=["withdrawn_at"])
            record_event(event_type="advertising.banner_withdrawn", actor=request.user, actor_role="ecarnet_staff", metadata={"resource_type": "ad_banner", "resource_id": str(banner.id)})
        return Response({"success": True, "data": admin_row(banner, timezone.now(), {})})


def slide(banner):
    return {"id": str(banner.id), "alt_text": banner.alt_text, "link_url": banner.link_url, "label": "Sponsorisé", "animated": banner.animated, "desktop_url": f"{BASE}/{banner.id}/image/desktop/", "mobile_url": f"{BASE}/{banner.id}/image/mobile/"}


def live_banners(now):
    return AdBanner.objects.defer(*HEAVY).filter(withdrawn_at__isnull=True, starts_at__lte=now, ends_at__gt=now).order_by("-starts_at", "-created_at")


class SpaceBannerView(APIView):
    """Bannières en cours, pour les quatre espaces (patient, professionnel, établissement, laboratoire). Aucun ciblage : tout le monde voit les mêmes.
    `data` reste la première bannière (compatibilité avec les anciens écrans) et `data.items` liste toutes celles en cours (8 au plus) : l'écran les fait défiler.
    Seule la première est comptée ici ; l'écran compte les suivantes quand elles s'affichent réellement (BannerImpressionView).
    « ads » est une fonction du pilote 1 (middleware) et ADS_ENABLED peut couper la diffusion ; l'écran ne la monte jamais dans les pages de santé."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not ads_enabled():
            return Response({"success": True, "data": None})
        banners = list(live_banners(timezone.now())[:MAX_SLIDES])
        if not banners:
            return Response({"success": True, "data": None})
        bump(banners[0], "impressions")
        return Response({"success": True, "data": {**slide(banners[0]), "items": [slide(banner) for banner in banners]}})


class BannerImpressionView(APIView):
    """Une bannière (autre que la première) vient de s'afficher dans le défilement : un affichage de plus, sans aucune identité."""
    permission_classes = [IsAuthenticated]

    def post(self, request, banner_id):
        now = timezone.now()
        banner = live_banners(now).filter(pk=banner_id).first()
        if banner is None or not ads_enabled():
            return fail("Bannière indisponible.", 404)
        bump(banner, "impressions")
        return Response({"success": True})


class BannerClickView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, banner_id):
        now = timezone.now()
        banner = AdBanner.objects.defer(*HEAVY).filter(pk=banner_id, withdrawn_at__isnull=True, starts_at__lte=now, ends_at__gt=now).first()
        if banner is None or not ads_enabled():
            return fail("Bannière indisponible.", 404)
        bump(banner, "clicks")
        return Response({"success": True})


def image_response(banner_id, variant, allowed, still=False):
    """Image WebP d'une variante ; `allowed(banner)` décide qui la voit. 404 identique pour « inconnue » et « interdite ».
    `still` : première image seulement, pour les personnes qui demandent moins d'animations (?still=1)."""
    if variant not in ("desktop", "mobile"):
        return fail("Image introuvable.", 404)
    banner = AdBanner.objects.defer(*[name for name in HEAVY if name != f"image_{variant}"]).filter(pk=banner_id).first()
    if banner is None or not allowed(banner):
        return fail("Image introuvable.", 404)
    content = bytes(getattr(banner, f"image_{variant}"))
    if still and banner.animated:
        content = still_frame(content)
    response = HttpResponse(content, content_type="image/webp")
    response["Cache-Control"] = "private, max-age=300"
    response["X-Content-Type-Options"] = "nosniff"
    return response


class BannerImageView(APIView):
    """Image d'une bannière côté espaces : seulement pendant la publication (et pendant que la diffusion est allumée)."""
    permission_classes = [IsAuthenticated]

    def get(self, request, banner_id, variant):
        live = lambda banner: banner.state(timezone.now()) == "live" and ads_enabled()
        return image_response(banner_id, variant, lambda banner: request.user.is_superuser or live(banner), still=request.query_params.get("still") == "1")


class AdminBannerImageView(APIView):
    """Aperçu d'une bannière dans la console (programmée, en ligne, terminée ou retirée), réservé au superutilisateur."""
    permission_classes = [IsAuthenticated, IsSuperuserOnly]

    def get(self, request, banner_id, variant):
        return image_response(banner_id, variant, lambda banner: True, still=request.query_params.get("still") == "1")
