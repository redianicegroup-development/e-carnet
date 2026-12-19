"""Audit N7 : l'application n'attribue plus le titre « Médecin » à qui s'inscrit comme professionnel.

Le titre n'est ni déclaré ni validé par personne à l'inscription : il reste vide, et les écrans
l'affichent comme « non renseigné ». La validation reste institutionnelle (rattachement actif).
"""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from .models import ProfessionalProfile

User = get_user_model()


class OnboardingDoesNotAssignATitleTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="nouveau", email="nouveau@example.test", password="local-test-password")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_new_professional_has_no_title_after_onboarding(self):
        response = self.client.patch("/api/v1/professionals/onboarding/", {"specialty": "Généraliste"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        profile = ProfessionalProfile.objects.get(user=self.user)
        self.assertEqual(profile.professional_title, "")
        self.assertEqual(profile.specialty, "Généraliste")
        self.assertEqual(response.data["data"]["professional_title"], "")

    def test_a_title_sent_by_the_client_is_ignored(self):
        self.client.patch(
            "/api/v1/professionals/onboarding/",
            {"professional_title": "Chirurgien", "specialty": "Généraliste"},
            format="json",
        )
        self.assertEqual(ProfessionalProfile.objects.get(user=self.user).professional_title, "")

    def test_onboarding_again_does_not_overwrite_an_existing_title(self):
        ProfessionalProfile.objects.create(user=self.user, professional_title="Sage-femme", specialty="Obstétrique")
        self.client.patch("/api/v1/professionals/onboarding/", {"specialty": "Pédiatrie"}, format="json")
        profile = ProfessionalProfile.objects.get(user=self.user)
        self.assertEqual(profile.professional_title, "Sage-femme")
        self.assertEqual(profile.specialty, "Pédiatrie")

    def test_post_alias_behaves_the_same(self):
        response = self.client.post("/api/v1/professionals/onboarding/", {"specialty": "Généraliste"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(ProfessionalProfile.objects.get(user=self.user).professional_title, "")
