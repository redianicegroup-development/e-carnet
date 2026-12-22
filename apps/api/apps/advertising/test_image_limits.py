"""Audit A21 : une image de bannière ne peut plus saturer la mémoire d'une petite instance (512 Mo, deux processus)."""
import threading
from io import BytesIO
from unittest import mock

from django.test import SimpleTestCase
from PIL import Image

from apps.advertising import images
from apps.advertising.images import BannerImageError, build_variants


def png(width, height):
    buffer = BytesIO()
    Image.new("RGB", (width, height), (30, 90, 140)).save(buffer, "PNG")
    return buffer.getvalue()


MOBILE = png(1500, 500)


def gif(width, height, frames=3):
    buffer = BytesIO()
    pictures = [Image.new("P", (width, height), index) for index in range(frames)]
    pictures[0].save(buffer, "GIF", save_all=True, append_images=pictures[1:], duration=100, loop=0)
    return buffer.getvalue()


class ImageLimitTests(SimpleTestCase):
    def test_the_limits_are_the_lowered_ones(self):
        self.assertEqual(images.MAX_SOURCE_PIXELS, 16_000_000)
        self.assertEqual(images.MAX_ANIMATED_FRAME_PIXELS, 4_000_000)

    def test_a_banner_of_the_documented_size_is_still_accepted(self):
        variants = build_variants(png(3000, 1000), MOBILE)
        self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (2400, 240))

    def test_a_still_image_above_the_pixel_limit_is_refused_before_being_loaded(self):
        with mock.patch.object(images, "MAX_SOURCE_PIXELS", 2_000_000):
            with self.assertRaisesMessage(BannerImageError, "trop grande en pixels"):
                build_variants(png(2000, 1500), MOBILE)

    def test_an_animated_image_above_the_frame_limit_is_published_as_a_still_image_with_a_message(self):
        with mock.patch.object(images, "MAX_ANIMATED_FRAME_PIXELS", 500_000):
            variants = build_variants(gif(1500, 500), MOBILE)
        self.assertFalse(variants["animated"])
        self.assertIn("image fixe a été publiée", variants["notice"])
        self.assertEqual(Image.open(BytesIO(variants["desktop"])).size, (2400, 240))

    def test_a_too_long_animation_is_not_decoded_frame_by_frame(self):
        with mock.patch.object(images, "MAX_SOURCE_FRAMES", 2):
            variants = build_variants(gif(1500, 500, frames=3), MOBILE)
        self.assertFalse(variants["animated"])


class OneImageAtATimeTests(SimpleTestCase):
    def test_a_second_image_waits_for_its_turn_and_then_gives_up_with_a_clear_message(self):
        images._PROCESSING_LOCK.acquire()  # une autre image est en cours de traitement
        try:
            with mock.patch.object(images, "PROCESSING_WAIT_SECONDS", 0.05):
                with self.assertRaisesMessage(BannerImageError, "Un autre envoi d'image est en cours"):
                    build_variants(png(3000, 1000), MOBILE)
        finally:
            images._PROCESSING_LOCK.release()

    def test_the_lock_is_released_even_when_the_image_is_refused(self):
        with self.assertRaises(BannerImageError):
            build_variants(b"pas une image", MOBILE)
        self.assertTrue(images._PROCESSING_LOCK.acquire(timeout=1))
        images._PROCESSING_LOCK.release()

    def test_two_threads_are_processed_one_after_the_other(self):
        running, peak, guard = 0, 0, threading.Lock()
        original = images._build_variants

        def watched(*args, **kwargs):
            nonlocal running, peak
            with guard:
                running += 1
                peak = max(peak, running)
            try:
                return original(*args, **kwargs)
            finally:
                with guard:
                    running -= 1

        data = png(3000, 1000)
        with mock.patch.object(images, "_build_variants", watched):
            workers = [threading.Thread(target=build_variants, args=(data, MOBILE)) for _ in range(4)]
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=60)
        self.assertEqual(peak, 1)
