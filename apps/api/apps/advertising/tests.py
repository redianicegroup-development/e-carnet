from datetime import timedelta
from io import BytesIO

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient

from apps.patients.models import PatientProfile

from .images import BannerImageError, build_variants
from .models import AdBanner, AdBannerDailyStat

User = get_user_model()
LIST = "/api/v1/advertising/admin/banners/"
CURRENT = "/api/v1/advertising/banner/"


def png(width=3000, height=1000, color=(40, 120, 100)):
    buffer = BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "PNG")
    return buffer.getvalue()


class BannerImageTests(TestCase):
    def test_ratio_is_3_to_1_for_both_variants_whatever_the_source(self):
        for size in ((3000, 1000), (2400, 1800), (1200, 1200 * 2)):
            variants = build_variants(png(*size))
            self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (1500, 500))
            self.assertEqual(Image.open(BytesIO(variants["mobile"])).size, (750, 250))
            self.assertLessEqual(len(variants["desktop"]), 200 * 1024)

    def test_rejects_small_unreadable_and_oversized_files(self):
        with self.assertRaises(BannerImageError):
            build_variants(png(900, 300))
        with self.assertRaises(BannerImageError):
            build_variants(b"not an image")
        with self.assertRaises(BannerImageError):
            build_variants(b"x" * (5 * 1024 * 1024 + 1))


class BannerApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(username="root@example.test", email="root@example.test", password="pw-root-12345", is_superuser=True, is_staff=True)
        self.patient_user = User.objects.create_user(username="pat@example.test", email="pat@example.test", password="pw-pat-12345")
        PatientProfile.objects.create(user=self.patient_user, first_name="Awa", last_name="Test")
        self.pro_user = User.objects.create_user(username="pro@example.test", email="pro@example.test", password="pw-pro-12345")

    def payload(self, **extra):
        now = timezone.now()
        data = {"image": SimpleUploadedFile("b.png", png(), content_type="image/png"), "alt_text": "Campagne de vaccination", "starts_at": (now - timedelta(hours=1)).isoformat(), "ends_at": (now + timedelta(days=7)).isoformat()}
        data.update(extra)
        return data

    def publish(self, **extra):
        self.client.force_authenticate(self.admin)
        return self.client.post(LIST, self.payload(**extra), format="multipart")

    def test_only_superuser_manages_banners(self):
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.get(LIST).status_code, 403)
        self.assertEqual(self.client.post(LIST, self.payload(), format="multipart").status_code, 403)

    @override_settings(ECARNET_PILOT_LEVEL=1, ECARNET_PILOT_CACHE_SECONDS=0)
    def test_console_preview_and_public_routes_both_work_at_pilot_1(self):
        """Les bannières sont une fonction du pilote 1 (05/12/2026) : la console lit sa propre route, et les accueils lisent la route publique."""
        banner_id = self.publish().json()["data"]["id"]
        item = self.client.get(LIST).json()["data"]["items"][0]
        for key in ("desktop_url", "mobile_url"):
            self.assertTrue(item[key].startswith(f"/api/v1/advertising/admin/banners/{banner_id}/image/"), "la console lit sa propre route, pas celle des accueils")
            image = self.client.get(item[key])
            self.assertEqual((image.status_code, image.headers["Content-Type"]), (200, "image/webp"))
            self.assertEqual(Image.open(BytesIO(image.content)).size, (1500, 500) if key == "desktop_url" else (750, 250))
        public = self.client.get(f"/api/v1/advertising/banners/{banner_id}/image/mobile/")
        self.assertEqual(public.status_code, 200, "pilote 1 : la route publique n'est plus fermée par le niveau")

    def test_console_preview_is_for_the_superuser_only_and_never_guesses(self):
        banner_id = self.publish().json()["data"]["id"]
        self.assertEqual(self.client.get(f"{LIST}{banner_id}/image/mobile/").status_code, 200)
        self.assertEqual(self.client.get(f"{LIST}{banner_id}/image/tablet/").status_code, 404)
        self.assertEqual(self.client.get(f"{LIST}{'00000000-0000-0000-0000-000000000000'}/image/mobile/").status_code, 404)
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.get(f"{LIST}{banner_id}/image/mobile/").status_code, 403)

    def test_a_withdrawn_banner_keeps_its_console_preview(self):
        banner_id = self.publish().json()["data"]["id"]
        self.assertEqual(self.client.post(f"{LIST}{banner_id}/withdraw/").status_code, 200)
        self.assertEqual(self.client.get(f"{LIST}{banner_id}/image/mobile/").status_code, 200)

    def test_publish_without_alt_text_uses_the_default(self):
        response = self.publish(alt_text="")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["data"]["alt_text"], "Bannière sponsorisée")

    def test_publish_validates_alt_text_link_and_dates(self):
        self.assertEqual(self.publish(alt_text="ab").status_code, 400)
        self.assertEqual(self.publish(link_url="http://exemple.test").status_code, 400)
        self.assertEqual(self.publish(link_url="javascript:alert(1)").status_code, 400)
        now = timezone.now()
        self.assertEqual(self.publish(starts_at=now.isoformat(), ends_at=(now - timedelta(days=1)).isoformat()).status_code, 400)
        self.assertEqual(AdBanner.objects.count(), 0)

    def test_publish_stores_two_variants_and_audits(self):
        response = self.publish(link_url="https://exemple.test/promo")
        self.assertEqual(response.status_code, 201, response.content)
        banner = AdBanner.objects.get()
        self.assertTrue(len(bytes(banner.image_desktop)) > 0 and len(bytes(banner.image_mobile)) > 0)
        self.assertEqual(response.json()["data"]["state"], "live")

    @override_settings(ADS_ENABLED=False)
    def test_patient_sees_nothing_while_public_activation_is_off(self):
        self.publish()
        self.client.force_authenticate(self.patient_user)
        self.assertIsNone(self.client.get(CURRENT).json()["data"])

    def test_patient_sees_live_banner_with_sponsored_label_and_it_is_counted_without_identity(self):
        banner_id = self.publish().json()["data"]["id"]
        self.client.force_authenticate(self.patient_user)
        data = self.client.get(CURRENT).json()["data"]
        self.assertEqual(data["id"], banner_id)
        self.assertEqual(data["label"], "Sponsorisé")
        self.assertEqual(self.client.get(data["desktop_url"]).status_code, 200)
        self.assertEqual(self.client.get(data["mobile_url"]).headers["Content-Type"], "image/webp")
        self.assertEqual(self.client.post(f"/api/v1/advertising/banners/{banner_id}/click/").status_code, 200)
        stat = AdBannerDailyStat.objects.get()
        self.assertEqual((stat.impressions, stat.clicks), (1, 1))

    @override_settings(ADS_ENABLED=True)
    def test_every_space_gets_the_same_banner_and_its_image(self):
        """Patient, professionnel, établissement et laboratoire : même bannière, même image (plus réservée aux patients)."""
        banner_id = self.publish().json()["data"]["id"]
        self.client.force_authenticate(self.pro_user)  # aucun profil patient : professionnel, établissement et laboratoire sont dans ce cas
        data = self.client.get(CURRENT).json()["data"]
        self.assertEqual(data["id"], banner_id)
        self.assertEqual(self.client.get(data["desktop_url"]).status_code, 200)
        self.assertEqual(self.client.get(data["mobile_url"]).status_code, 200)
        self.assertEqual(self.client.post(f"/api/v1/advertising/banners/{banner_id}/click/").status_code, 200)

    @override_settings(ADS_ENABLED=True)
    def test_anonymous_visitors_never_get_the_banner(self):
        self.publish()
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(CURRENT).status_code, (401, 403))

    def test_ads_are_open_from_pilot_1_and_only_the_server_switch_can_stop_them(self):
        """Pilote 1, 2 ou 3 : la bannière est servie à chaque espace ; seul ADS_ENABLED peut couper la diffusion."""
        from apps.identity.models import PlatformPilot
        from apps.identity.pilot import clear_pilot_cache, feature_enabled
        banner_id = self.publish().json()["data"]["id"]
        for level in (1, 2, 3):
            PlatformPilot.objects.update_or_create(pk=1, defaults={"level": level})
            clear_pilot_cache()
            self.assertTrue(feature_enabled("ads"), f"pilote {level}")
            for user in (self.patient_user, self.pro_user):
                self.client.force_authenticate(user)
                self.assertEqual(self.client.get(CURRENT).json()["data"]["id"], banner_id, f"pilote {level}")
        self.client.force_authenticate(self.admin)
        with override_settings(ADS_ENABLED=False):
            self.assertFalse(self.client.get(LIST).json()["data"]["ads_enabled"])
            self.client.force_authenticate(self.pro_user)
            self.assertIsNone(self.client.get(CURRENT).json()["data"])

    @override_settings(ADS_ENABLED=True)
    def test_scheduled_ended_and_withdrawn_banners_are_not_shown(self):
        now = timezone.now()
        self.publish(starts_at=(now + timedelta(days=1)).isoformat(), ends_at=(now + timedelta(days=2)).isoformat())
        self.client.force_authenticate(self.patient_user)
        self.assertIsNone(self.client.get(CURRENT).json()["data"])
        live_id = self.publish().json()["data"]["id"]
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.post(f"/api/v1/advertising/admin/banners/{live_id}/withdraw/").json()["data"]["state"], "withdrawn")
        self.client.force_authenticate(self.patient_user)
        self.assertIsNone(self.client.get(CURRENT).json()["data"])

    @override_settings(ADS_ENABLED=True)
    def test_latest_scheduled_banner_wins_when_periods_overlap(self):
        now = timezone.now()
        self.publish(alt_text="Ancienne bannière", starts_at=(now - timedelta(days=2)).isoformat())
        newer = self.publish(alt_text="Nouvelle bannière", starts_at=(now - timedelta(hours=1)).isoformat())
        self.assertEqual(newer.json()["data"]["overlaps"], 1)
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.get(CURRENT).json()["data"]["alt_text"], "Nouvelle bannière")
