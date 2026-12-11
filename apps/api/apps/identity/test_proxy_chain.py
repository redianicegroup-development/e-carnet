"""Audit A08 : l'adresse retenue derrière Vercel puis Render, et le diagnostic qui permet de vérifier le réglage sans écrire d'adresse."""
from django.http import HttpResponse
from django.conf import settings
from django.test import RequestFactory, SimpleTestCase, override_settings

from .middleware import ProxyChainDiagnosticMiddleware, client_ip

CLIENT, VERCEL, SPOOFED = "198.51.100.7", "203.0.113.9", "6.6.6.6"


def rest_framework_with(proxies):
    return {**settings.REST_FRAMEWORK, "NUM_PROXIES": proxies}


def request_with(forwarded=None, remote="10.0.0.1", path="/api/v1/identity/login/"):
    extra = {"REMOTE_ADDR": remote}
    if forwarded is not None:
        extra["HTTP_X_FORWARDED_FOR"] = forwarded
    return RequestFactory().get(path, **extra)


class ClientIpChainTests(SimpleTestCase):
    def test_with_one_trusted_proxy_a_visitor_behind_vercel_gets_vercels_address(self):
        """Le défaut actuel : si Render voit « visiteur, Vercel », l'adresse retenue est celle de Vercel, partagée par tout le monde."""
        with override_settings(REST_FRAMEWORK=rest_framework_with(1)):
            self.assertEqual(client_ip(request_with(f"{CLIENT}, {VERCEL}")), VERCEL)

    def test_with_two_trusted_proxies_each_visitor_keeps_his_own_address(self):
        with override_settings(REST_FRAMEWORK=rest_framework_with(2)):
            self.assertEqual(client_ip(request_with(f"{CLIENT}, {VERCEL}")), CLIENT)

    def test_an_address_added_by_the_caller_on_the_left_never_wins(self):
        with override_settings(REST_FRAMEWORK=rest_framework_with(2)):
            self.assertEqual(client_ip(request_with(f"{SPOOFED}, {CLIENT}, {VERCEL}")), CLIENT)

    def test_a_chain_shorter_than_the_setting_falls_back_to_its_first_address(self):
        with override_settings(REST_FRAMEWORK=rest_framework_with(2)):
            self.assertEqual(client_ip(request_with(CLIENT)), CLIENT)

    def test_without_header_or_without_proxies_the_connection_address_is_used(self):
        with override_settings(REST_FRAMEWORK=rest_framework_with(2)):
            self.assertEqual(client_ip(request_with(None, remote="10.0.0.1")), "10.0.0.1")
        with override_settings(REST_FRAMEWORK=rest_framework_with(None)):
            self.assertEqual(client_ip(request_with(f"{SPOOFED}", remote="10.0.0.1")), "10.0.0.1")


class ProxyChainDiagnosticTests(SimpleTestCase):
    def middleware(self):
        return ProxyChainDiagnosticMiddleware(lambda request: HttpResponse("ok"))

    @override_settings(ECARNET_LOG_PROXY_CHAIN=True, REST_FRAMEWORK=rest_framework_with(1))
    def test_the_diagnostic_reports_hops_and_the_shared_hop_but_never_an_address(self):
        with self.assertLogs("ecarnet.proxy_chain", level="WARNING") as captured:
            response = self.middleware()(request_with(f"{CLIENT}, {VERCEL}"))
        self.assertEqual(response.status_code, 200)
        line = captured.output[0]
        self.assertIn("hops=2", line)
        self.assertIn("trusted=1", line)
        self.assertIn("picked=last_hop", line)
        for address in (CLIENT, VERCEL, "10.0.0.1"):
            self.assertNotIn(address, line)

    @override_settings(ECARNET_LOG_PROXY_CHAIN=True, REST_FRAMEWORK=rest_framework_with(2))
    def test_with_the_right_setting_the_diagnostic_says_the_visitor_is_not_the_last_hop(self):
        with self.assertLogs("ecarnet.proxy_chain", level="WARNING") as captured:
            self.middleware()(request_with(f"{CLIENT}, {VERCEL}"))
        self.assertIn("picked=earlier_hop", captured.output[0])

    @override_settings(ECARNET_LOG_PROXY_CHAIN=False)
    def test_the_diagnostic_is_silent_by_default(self):
        with self.assertNoLogs("ecarnet.proxy_chain", level="WARNING"):
            self.middleware()(request_with(f"{CLIENT}, {VERCEL}"))

    @override_settings(ECARNET_LOG_PROXY_CHAIN=True)
    def test_health_checks_and_non_api_paths_are_not_logged(self):
        with self.assertNoLogs("ecarnet.proxy_chain", level="WARNING"):
            self.middleware()(request_with(f"{CLIENT}, {VERCEL}", path="/api/v1/health/ready/"))
            self.middleware()(request_with(f"{CLIENT}, {VERCEL}", path="/admin/"))

    @override_settings(ECARNET_LOG_PROXY_CHAIN=True)
    def test_the_diagnostic_stops_after_a_few_lines(self):
        middleware = self.middleware()
        with self.assertLogs("ecarnet.proxy_chain", level="WARNING") as captured:
            for _ in range(60):
                middleware(request_with(f"{CLIENT}, {VERCEL}"))
        self.assertEqual(len(captured.output), 30)
