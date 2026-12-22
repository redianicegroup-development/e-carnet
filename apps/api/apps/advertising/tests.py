from datetime import timedelta
import os
from io import BytesIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image, ImageDraw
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


def gif(width=2400, height=240, frames=12, duration=80):
    """GIF animé (un disque qui traverse l'image) comme celui qu'un annonceur fournit."""
    images = []
    for index in range(frames):
        image = Image.new("RGB", (width, height), (30, 90 + index * 5 % 120, 140))
        ImageDraw.Draw(image).ellipse((index * width // frames, height // 3, index * width // frames + height // 2, height), fill=(255, 255, 255))
        images.append(image)
    buffer = BytesIO()
    images[0].save(buffer, "GIF", save_all=True, append_images=images[1:], duration=duration, loop=0)
    return buffer.getvalue()


MOBILE = png(1500, 500)  # image mobile 3:1 valide pour les tests


def frames_of(data):
    image = Image.open(BytesIO(data))
    return image.format, image.size, getattr(image, "n_frames", 1)


class BannerImageTests(TestCase):
    def test_desktop_is_10_to_1_and_mobile_is_3_to_1_whatever_the_sources(self):
        for desktop_size, mobile_size in (((3000, 300), (1500, 500)), ((4000, 1000), (2400, 1800)), ((2400, 240), (750, 250)), ((1700, 3400), (900, 2700))):
            variants = build_variants(png(*desktop_size), png(*mobile_size))
            self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (2400, 240))
            self.assertEqual(Image.open(BytesIO(variants["mobile"])).size, (750, 250))
            self.assertLessEqual(len(variants["desktop"]), 200 * 1024)
            self.assertLessEqual(len(variants["mobile"]), 200 * 1024)

    def test_each_variant_comes_from_its_own_image(self):
        variants = build_variants(png(2400, 240, color=(200, 40, 40)), png(1500, 1000, color=(30, 30, 200)))
        self.assertGreater(Image.open(BytesIO(variants["desktop"])).convert("RGB").getpixel((10, 10))[0], 150, "ordinateur : l'image rouge")
        self.assertGreater(Image.open(BytesIO(variants["mobile"])).convert("RGB").getpixel((10, 10))[2], 150, "mobile : l'image bleue")

    def test_a_bad_image_is_reported_with_the_variant_it_belongs_to(self):
        with self.assertRaisesMessage(BannerImageError, "Image ordinateur : "):
            build_variants(b"pas une image", MOBILE)
        with self.assertRaisesMessage(BannerImageError, "Image mobile : "):
            build_variants(png(2400, 240), b"pas une image")
        with self.assertRaisesMessage(BannerImageError, "Image mobile : Importez une image"):
            build_variants(png(2400, 240), b"")

    def test_any_size_and_ratio_is_accepted_and_a_small_image_only_gets_a_warning(self):
        for size in ((900, 300), (1500, 150), (100, 100), (10, 10), (4000, 200), (300, 3000)):
            variants = build_variants(png(*size), png(*size))
            self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (2400, 240), size)
            self.assertEqual(Image.open(BytesIO(variants["mobile"])).size, (750, 250), size)
        self.assertIn("peut paraître floue", build_variants(png(300, 100), MOBILE)["notice"])
        self.assertEqual(build_variants(png(2400, 240), MOBILE)["notice"], "")
        with self.assertRaises(BannerImageError):
            build_variants(png(), b"x" * (5 * 1024 * 1024 + 1))  # le seul plafond : le poids et la mémoire du serveur

    def test_every_common_image_format_is_accepted(self):
        source = Image.new("RGB", (1800, 600), (200, 40, 40))
        for fmt in ("PNG", "JPEG", "WEBP", "GIF", "BMP", "TIFF", "AVIF", "MPO"):
            buffer = BytesIO()
            source.save(buffer, fmt, **({"save_all": True, "append_images": [source.copy()]} if fmt == "MPO" else {}))
            variants = build_variants(buffer.getvalue(), buffer.getvalue())
            self.assertFalse(variants["animated"], fmt)
            self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (2400, 240), fmt)

    def test_a_very_detailed_image_is_lightened_instead_of_refused(self):
        noise = BytesIO()
        Image.frombytes("RGB", (1600, 480), os.urandom(1600 * 480 * 3)).save(noise, "PNG")
        variants = build_variants(noise.getvalue(), noise.getvalue())
        self.assertLessEqual(len(variants["desktop"]), 200 * 1024)
        self.assertLessEqual(len(variants["mobile"]), 200 * 1024)

    def test_an_animated_gif_stays_animated_in_its_variant(self):
        variants = build_variants(gif(frames=12, duration=80), gif(750, 250, frames=12, duration=80))
        self.assertTrue(variants["animated"])
        self.assertEqual(variants["notice"], "")
        self.assertEqual(frames_of(variants["desktop"]), ("WEBP", (2400, 240), 12))
        self.assertEqual(frames_of(variants["mobile"]), ("WEBP", (750, 250), 12))
        self.assertLessEqual(len(variants["desktop"]), 900 * 1024)
        self.assertLessEqual(len(variants["mobile"]), 450 * 1024)

    def test_each_image_is_animated_or_still_on_its_own(self):
        pc_only = build_variants(gif(), MOBILE)
        self.assertTrue(pc_only["animated"])
        self.assertEqual(frames_of(pc_only["desktop"])[2], 12)
        self.assertEqual(frames_of(pc_only["mobile"])[2], 1)
        mobile_only = build_variants(png(), gif(750, 250))
        self.assertTrue(mobile_only["animated"])
        self.assertEqual(frames_of(mobile_only["desktop"])[2], 1)
        self.assertEqual(frames_of(mobile_only["mobile"])[2], 12)

    def test_small_gifs_stay_animated_and_only_get_a_warning_when_very_small(self):
        small = build_variants(gif(820, 82, frames=8), MOBILE)
        self.assertTrue(small["animated"])
        self.assertEqual(frames_of(small["desktop"])[1], (820, 82))
        self.assertEqual(small["notice"], "")
        tiny = build_variants(gif(500, 50, frames=6), MOBILE)
        self.assertTrue(tiny["animated"])
        self.assertEqual(frames_of(tiny["desktop"])[1], (500, 50))
        self.assertIn("peut paraître floue", tiny["notice"])

    def test_a_gif_too_heavy_to_stay_animated_falls_back_to_the_still_image_with_a_message(self):
        with mock.patch.dict("apps.advertising.images.MAX_ANIMATED_BYTES", {"desktop": 2000, "mobile": 2000}):
            variants = build_variants(gif(frames=12), MOBILE)
        self.assertFalse(variants["animated"])
        self.assertIn("trop lourde", variants["notice"])
        self.assertEqual(frames_of(variants["desktop"]), ("WEBP", (2400, 240), 1))

    def test_a_still_image_is_never_flagged_animated(self):
        variants = build_variants(png(), MOBILE)
        self.assertFalse(variants["animated"])
        self.assertEqual(variants["notice"], "")


class BannerApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(username="root@example.test", email="root@example.test", password="pw-root-12345", is_superuser=True, is_staff=True)
        self.patient_user = User.objects.create_user(username="pat@example.test", email="pat@example.test", password="pw-pat-12345")
        PatientProfile.objects.create(user=self.patient_user, first_name="Awa", last_name="Test")
        self.pro_user = User.objects.create_user(username="pro@example.test", email="pro@example.test", password="pw-pro-12345")

    def payload(self, **extra):
        now = timezone.now()
        data = {"image": SimpleUploadedFile("b.png", png(), content_type="image/png"), "image_mobile": SimpleUploadedFile("m.png", MOBILE, content_type="image/png"), "alt_text": "Campagne de vaccination", "starts_at": (now - timedelta(hours=1)).isoformat(), "ends_at": (now + timedelta(days=7)).isoformat()}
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
            self.assertEqual(Image.open(BytesIO(image.content)).size, (2400, 240) if key == "desktop_url" else (750, 250))
        public = self.client.get(f"/api/v1/advertising/banners/{banner_id}/image/mobile/")
        self.assertEqual(public.status_code, 200, "pilote 1 : la route publique n'est plus fermée par le niveau")

    def test_both_images_are_required_and_each_one_gives_its_own_variant(self):
        response = self.publish(image=SimpleUploadedFile("pc.png", png(2400, 240), content_type="image/png"), image_mobile=SimpleUploadedFile("mob.png", png(1500, 500), content_type="image/png"))
        self.assertEqual(response.status_code, 201, response.content)
        banner_id = response.json()["data"]["id"]
        self.assertEqual(Image.open(BytesIO(self.client.get(f"{LIST}{banner_id}/image/desktop/").content)).size, (2400, 240))
        self.assertEqual(Image.open(BytesIO(self.client.get(f"{LIST}{banner_id}/image/mobile/").content)).size, (750, 250))
        self.client.force_authenticate(self.admin)
        without_mobile = self.payload()
        del without_mobile["image_mobile"]
        missing = self.client.post(LIST, without_mobile, format="multipart")
        self.assertEqual((missing.status_code, "mobile" in missing.json()["message"]), (400, True))
        without_pc = self.payload()
        del without_pc["image"]
        self.assertEqual(self.client.post(LIST, without_pc, format="multipart").status_code, 400)
        refused = self.publish(image_mobile=SimpleUploadedFile("mob.png", b"pas une image", content_type="image/png"))
        self.assertEqual(refused.status_code, 400)
        self.assertIn("Image mobile", refused.json()["message"])
        self.assertEqual(AdBanner.objects.count(), 1, "rien n'est publié quand une des deux images est refusée")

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

    @override_settings(ADS_ENABLED=True)
    def test_every_live_banner_is_listed_for_the_slider_and_the_first_stays_at_the_top_level(self):
        now = timezone.now()
        oldest = self.publish(alt_text="Première", starts_at=(now - timedelta(days=3)).isoformat()).json()["data"]["id"]
        middle = self.publish(alt_text="Deuxième", starts_at=(now - timedelta(days=2)).isoformat()).json()["data"]["id"]
        newest = self.publish(alt_text="Troisième", starts_at=(now - timedelta(days=1)).isoformat()).json()["data"]["id"]
        self.publish(alt_text="Pas encore", starts_at=(now + timedelta(days=1)).isoformat(), ends_at=(now + timedelta(days=2)).isoformat())
        self.client.force_authenticate(self.patient_user)
        data = self.client.get(CURRENT).json()["data"]
        self.assertEqual([item["id"] for item in data["items"]], [newest, middle, oldest], "toutes les bannières en cours, la plus récente d'abord, aucune programmée")
        self.assertEqual(data["id"], newest, "l'ancien format (première bannière à la racine) reste valable")
        self.assertEqual(data["alt_text"], "Troisième")
        for item in data["items"]:
            self.assertEqual(self.client.get(item["mobile_url"]).status_code, 200)
            self.assertIn("animated", item)

    @override_settings(ADS_ENABLED=True)
    def test_the_slider_is_capped_at_eight_banners(self):
        for index in range(10):
            self.publish(alt_text=f"Bannière {index}")
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(len(self.client.get(CURRENT).json()["data"]["items"]), 8)

    @override_settings(ADS_ENABLED=True)
    def test_only_the_first_banner_is_counted_on_load_and_the_others_when_they_are_shown(self):
        now = timezone.now()
        first = self.publish(alt_text="Première", starts_at=(now - timedelta(days=2)).isoformat()).json()["data"]["id"]
        second = self.publish(alt_text="Deuxième", starts_at=(now - timedelta(days=1)).isoformat()).json()["data"]["id"]
        self.client.force_authenticate(self.patient_user)
        self.client.get(CURRENT)
        self.assertEqual(AdBannerDailyStat.objects.get(banner_id=second).impressions, 1)
        self.assertFalse(AdBannerDailyStat.objects.filter(banner_id=first).exists(), "une bannière jamais affichée n'est pas comptée")
        self.assertEqual(self.client.post(f"/api/v1/advertising/banners/{first}/impression/").status_code, 200)
        self.assertEqual(AdBannerDailyStat.objects.get(banner_id=first).impressions, 1)

    @override_settings(ADS_ENABLED=True)
    def test_impressions_are_refused_for_withdrawn_banners_unknown_ids_and_anonymous_visitors(self):
        banner_id = self.publish().json()["data"]["id"]
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.post("/api/v1/advertising/banners/00000000-0000-0000-0000-000000000000/impression/").status_code, 404)
        self.client.force_authenticate(self.admin)
        self.client.post(f"{LIST}{banner_id}/withdraw/")
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.post(f"/api/v1/advertising/banners/{banner_id}/impression/").status_code, 404)
        self.client.force_authenticate(None)
        self.assertIn(self.client.post(f"/api/v1/advertising/banners/{banner_id}/impression/").status_code, (401, 403))

    @override_settings(ADS_ENABLED=False)
    def test_impressions_are_refused_while_public_activation_is_off(self):
        banner_id = self.publish().json()["data"]["id"]
        self.client.force_authenticate(self.patient_user)
        self.assertEqual(self.client.post(f"/api/v1/advertising/banners/{banner_id}/impression/").status_code, 404)

    def test_an_animated_gif_is_published_animated_and_the_console_says_so(self):
        response = self.publish(image=SimpleUploadedFile("pub.gif", gif(), content_type="image/gif"))
        self.assertEqual(response.status_code, 201, response.content)
        data = response.json()["data"]
        self.assertTrue(data["animated"])
        self.assertEqual(data["notice"], "")
        self.assertTrue(AdBanner.objects.get().animated)
        listed = self.client.get(LIST).json()["data"]["items"][0]
        self.assertTrue(listed["animated"])
        image = self.client.get(listed["desktop_url"])
        self.assertEqual((image.status_code, image.headers["Content-Type"]), (200, "image/webp"))
        self.assertEqual(frames_of(image.content)[2], 12, "l'animation est servie telle quelle")

    def test_a_still_view_of_an_animated_banner_has_one_frame_and_a_still_banner_is_unchanged(self):
        animated_id = self.publish(image=SimpleUploadedFile("pub.gif", gif(), content_type="image/gif")).json()["data"]["id"]
        still_id = self.publish().json()["data"]["id"]
        poster = self.client.get(f"{LIST}{animated_id}/image/mobile/?still=1")
        self.assertEqual((poster.status_code, frames_of(poster.content)), (200, ("WEBP", (750, 250), 1)))
        self.assertEqual(self.client.get(f"{LIST}{still_id}/image/mobile/?still=1").content, self.client.get(f"{LIST}{still_id}/image/mobile/").content)
        public = self.client.get(f"/api/v1/advertising/banners/{animated_id}/image/desktop/?still=1")
        self.assertEqual(frames_of(public.content)[2], 1)

    def test_a_gif_too_heavy_to_stay_animated_is_published_still_with_a_notice(self):
        with mock.patch.dict("apps.advertising.images.MAX_ANIMATED_BYTES", {"desktop": 2000, "mobile": 2000}):
            response = self.publish(image=SimpleUploadedFile("pub.gif", gif(), content_type="image/gif"))
        self.assertEqual(response.status_code, 201, response.content)
        data = response.json()["data"]
        self.assertFalse(data["animated"])
        self.assertIn("trop lourde", data["notice"])
