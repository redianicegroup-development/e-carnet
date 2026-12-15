"""Audit A04 (phase 2) : Redis est un interrupteur dormant ; sans lui rien ne change, avec lui un Redis arrêté ne doit pas faire échouer la connexion."""
from unittest import mock

from django.test import SimpleTestCase

from config import failsoft
from config.cache_settings import CACHED_DB_SESSIONS, DATABASE_CACHE, REDIS_BACKEND, RedisConfigurationError, production_cache


class ProductionCacheTests(SimpleTestCase):
    def test_without_a_redis_url_the_database_cache_is_kept(self):
        self.assertEqual(production_cache({}), (DATABASE_CACHE, None))
        self.assertEqual(production_cache({"ECARNET_REDIS_URL": "   "}), (DATABASE_CACHE, None))
        self.assertEqual(DATABASE_CACHE["default"]["BACKEND"], "django.core.cache.backends.db.DatabaseCache")
        self.assertEqual(DATABASE_CACHE["default"]["LOCATION"], "ecarnet_cache")

    def test_with_a_redis_url_the_cache_leaves_the_database_and_sessions_become_cached_db(self):
        caches, sessions = production_cache({"ECARNET_REDIS_URL": "rediss://default:motdepasse@hote.exemple:6380"}, redis_available=True)
        self.assertEqual(caches["default"]["BACKEND"], REDIS_BACKEND)
        self.assertEqual(caches["default"]["LOCATION"], "rediss://default:motdepasse@hote.exemple:6380")
        self.assertEqual(caches["default"]["KEY_PREFIX"], "ecarnet")
        self.assertEqual(caches["default"]["OPTIONS"], {"socket_connect_timeout": 2, "socket_timeout": 2})
        self.assertEqual(sessions, CACHED_DB_SESSIONS)  # lues dans Redis, écrites en base : elles survivent à un redémarrage de Redis

    def test_a_badly_written_url_or_a_missing_package_refuses_to_start(self):
        with self.assertRaisesMessage(RedisConfigurationError, "redis:// ou rediss://"):
            production_cache({"ECARNET_REDIS_URL": "http://hote"}, redis_available=True)
        with self.assertRaisesMessage(RedisConfigurationError, "paquet « redis » n'est pas installé"):
            production_cache({"ECARNET_REDIS_URL": "redis://hote:6379"}, redis_available=False)

    def test_the_url_is_never_part_of_an_error_message(self):
        with self.assertRaises(RedisConfigurationError) as raised:
            production_cache({"ECARNET_REDIS_URL": "http://utilisateur:secret@hote"}, redis_available=True)
        self.assertNotIn("secret", str(raised.exception))


class FakeRedisError(Exception):
    __module__ = "redis.exceptions"


class FailSoftTests(SimpleTestCase):
    def setUp(self):
        failsoft._last_logged = -failsoft.LOG_EVERY_SECONDS

    def cache(self, error):
        class Fake:
            @failsoft.soft(lambda key, default=None, *a, **k: default)
            def get(self, key, default=None):
                raise error

            @failsoft.soft(True)
            def add(self, key, value):
                raise error

            @failsoft.soft(lambda key, delta=1, *a, **k: delta)
            def incr(self, key, delta=1):
                raise error
        return Fake()

    def test_a_redis_outage_gives_the_default_instead_of_an_error(self):
        fake = self.cache(FakeRedisError("Connection refused"))
        self.assertIsNone(fake.get("k"))
        self.assertEqual(fake.get("k", 7), 7)
        self.assertEqual(fake.get("k", default=9), 9)
        self.assertTrue(fake.add("k", 1))
        self.assertEqual(fake.incr("k"), 1)

    def test_a_network_failure_is_also_a_cache_outage(self):
        self.assertTrue(failsoft.is_cache_outage(ConnectionRefusedError()))
        self.assertTrue(failsoft.is_cache_outage(TimeoutError()))
        self.assertTrue(failsoft.is_cache_outage(FakeRedisError()))

    def test_a_real_bug_is_not_swallowed(self):
        self.assertFalse(failsoft.is_cache_outage(ValueError("clé invalide")))
        fake = self.cache(ValueError("clé invalide"))
        with self.assertRaises(ValueError):
            fake.get("k")

    def test_the_outage_is_logged_once_a_minute(self):
        with self.assertLogs("ecarnet.cache", level="WARNING") as captured:
            self.assertTrue(failsoft.log_outage(FakeRedisError(), now=1000.0))
            self.assertFalse(failsoft.log_outage(FakeRedisError(), now=1030.0))
            self.assertTrue(failsoft.log_outage(FakeRedisError(), now=1061.0))
        self.assertEqual(len(captured.output), 2)
        self.assertIn("limites de débit sont suspendues", captured.output[0])
        self.assertNotIn("motdepasse", "".join(captured.output))
