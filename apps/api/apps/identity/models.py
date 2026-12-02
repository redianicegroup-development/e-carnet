import uuid

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from .theme import default_theme


class ThemePreference(models.Model):
    """Préférences d'apparence privées à un compte, jamais à un carnet partagé."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="theme_preference")
    theme = models.JSONField(default=default_theme)
    updated_at = models.DateTimeField(auto_now=True)
    class Meta:
        verbose_name = "préférence de thème"
        verbose_name_plural = "préférences de thème"
    def __str__(self):
        return f"Thème du compte {self.user_id}"


class AccountProfile(models.Model):
    """Identité de présentation privée et éditable au niveau du compte."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="account_profile")
    public_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    avatar_url = models.URLField(max_length=500, blank=True)
    avatar_data = models.TextField(blank=True)
    recovery_question = models.CharField(max_length=200, blank=True)
    recovery_answer_hash = models.CharField(max_length=256, blank=True)
    # Protection contre les tentatives de devinette de la réponse (voir identity/recovery.py) : compteur durable, remis à zéro au succès.
    recovery_failures = models.PositiveSmallIntegerField(default=0)
    recovery_locked_until = models.DateTimeField(null=True, blank=True)
    # Mot de passe temporaire remis par l'équipe (ex. responsable d'établissement) : il ne sert qu'à une première connexion,
    # après laquelle le changement est imposé côté serveur (identity/middleware.py) tant que ce drapeau n'est pas levé.
    must_change_password = models.BooleanField(default=False)
    temporary_password_expires_at = models.DateTimeField(null=True, blank=True)
    # Copie chiffrée (Fernet) du mot de passe temporaire, relue par l'équipe pour le retransmettre en cas d'oubli (voir temporary_password.py).
    # Vidée à la révocation de l'accès ; conservée après l'activation pour l'afficher « utilisée », sans valeur : le mot de passe a été remplacé.
    temporary_password_sealed = models.TextField(blank=True, default="")
    # Désactivation décidée par l'équipe Mon E‑Carnet (console → Utilisateurs). Tant qu'elle est posée, une suspension demandée par la personne
    # ne rouvre jamais le compte à son échéance : seule la réactivation par l'équipe le fait (voir identity/account_state.py).
    staff_deactivated_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)


class AccountContext(models.Model):
    """Contexte d’usage sélectionné par un compte, sans créer de doublon d’identité."""
    ROLE_CHOICES = (("patient", "Patient"), ("professional", "Professionnel"), ("establishment", "Établissement"))
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="account_contexts")
    role = models.CharField(max_length=24, choices=ROLE_CHOICES)
    is_active = models.BooleanField(default=False)
    onboarding_completed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=("user", "role"), name="unique_user_context_role")]
        ordering = ("role",)


class AuthIdentity(models.Model):
    """Identité fournie par Google, Facebook ou Apple, rattachée à un compte interne."""
    PROVIDER_CHOICES = (("google", "Google"), ("facebook", "Facebook"), ("apple", "Apple"))
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="auth_identities")
    provider = models.CharField(max_length=20, choices=PROVIDER_CHOICES)
    provider_user_id = models.CharField(max_length=255)
    email = models.EmailField(blank=True)
    display_name = models.CharField(max_length=180, blank=True)
    avatar_url = models.URLField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("provider", "provider_user_id"), name="unique_provider_identity"),
            models.UniqueConstraint(fields=("user", "provider"), name="unique_user_provider_identity"),
        ]
        indexes = [models.Index(fields=("provider", "email"))]


class AnonymousVisitor(models.Model):
    """Compteur agrégé associé à un UUID aléatoire, sans données directement identifiantes."""
    PAGE_CATEGORIES = (
        ("landing", "Accueil"), ("public", "Page publique"), ("auth", "Connexion / inscription"),
        ("patient", "Espace patient"), ("professional", "Espace professionnel"),
        ("establishment", "Espace établissement"), ("other", "Autre page"),
    )
    AUTH_EVENTS = (
        ("auth_page", "Page de connexion consultée"), ("login_success", "Connexion réussie"),
        ("login_failure", "Échec de connexion"), ("registration", "Inscription"),
        ("oauth_success", "Connexion OAuth réussie"), ("oauth_link", "Fournisseur OAuth lié"),
    )
    CLICK_CATEGORIES = tuple((value, label) for value, label in (
        ("signup", "Inscription"), ("professional_signup", "Inscription professionnel"),
        ("login", "Connexion"), ("establishment_contact", "Contact établissement"),
        ("faq", "FAQ"), ("security", "Sécurité"), ("about", "À propos"),
        ("navigation", "Navigation interne"), ("external", "Lien externe"),
        ("feedback_open", "Ouverture feedback"), ("action", "Action"), ("other", "Autre"),
    ))
    visitor_id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    first_seen = models.DateTimeField(auto_now_add=True)
    last_seen = models.DateTimeField(db_index=True)
    page_view_count = models.PositiveBigIntegerField(default=0)
    public_page_view_count = models.PositiveBigIntegerField(default=0)
    auth_page_view_count = models.PositiveBigIntegerField(default=0)
    login_success_count = models.PositiveIntegerField(default=0)
    login_failure_count = models.PositiveIntegerField(default=0)
    registration_count = models.PositiveIntegerField(default=0)
    oauth_success_count = models.PositiveIntegerField(default=0)
    oauth_link_count = models.PositiveIntegerField(default=0)
    last_page_category = models.CharField(max_length=24, choices=PAGE_CATEGORIES, default="other")
    last_auth_event = models.CharField(max_length=24, choices=AUTH_EVENTS, blank=True)
    last_auth_event_at = models.DateTimeField(null=True, blank=True)
    click_count = models.PositiveBigIntegerField(default=0)
    last_click_category = models.CharField(max_length=32, choices=CLICK_CATEGORIES, blank=True)
    last_click_page_category = models.CharField(max_length=24, choices=PAGE_CATEGORIES, default="other")
    last_click_at = models.DateTimeField(null=True, blank=True)
    survey_prompted_at = models.DateTimeField(null=True, blank=True)
    survey_completed_at = models.DateTimeField(null=True, blank=True)
    visitor_survey_prompted_at = models.DateTimeField(null=True, blank=True)
    visitor_survey_completed_at = models.DateTimeField(null=True, blank=True)
    first_product_action_at = models.DateTimeField(null=True, blank=True)
    product_survey_prompted_at = models.DateTimeField(null=True, blank=True)
    product_survey_completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "visiteur anonyme"
        verbose_name_plural = "visiteurs anonymes"
        ordering = ("-last_seen",)

    def __str__(self):
        return f"Visiteur anonyme {self.visitor_id}"


class SiteFeedback(models.Model):
    CATEGORY_CHOICES = (("bug", "Problème"), ("idea", "Suggestion"), ("question", "Question"), ("other", "Autre"))
    STATUS_CHOICES = (("new", "Nouveau"), ("in_progress", "En cours"), ("resolved", "Traité"))

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    category = models.CharField(max_length=20, choices=CATEGORY_CHOICES, default="idea")
    # Le message peut rester vide quand la personne n'a donné qu'une note (voir `rating`).
    message = models.TextField(max_length=2000, blank=True, default="")
    # Note de l'application, de 1 à 5 étoiles (« Noter l'application ») ; vide pour un retour sans note.
    rating = models.PositiveSmallIntegerField(null=True, blank=True, validators=[MinValueValidator(1), MaxValueValidator(5)])
    page_category = models.CharField(max_length=24, choices=AnonymousVisitor.PAGE_CATEGORIES, default="landing")
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="new", db_index=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-submitted_at",)
        verbose_name = "retour utilisateur"
        verbose_name_plural = "retours utilisateurs"

    def __str__(self):
        return f"Feedback {self.category} · {self.submitted_at:%Y-%m-%d %H:%M}"


class ContactMessage(models.Model):
    """Message écrit depuis le formulaire de contact de la landing.

    Contrairement à SiteFeedback (anonyme), celui-ci contient des données personnelles : nom, prénom et un moyen de
    réponse. On ne garde que ce qui sert à répondre : ni IP, ni user-agent, ni page d'origine."""
    SUBJECT_CHOICES = (
        ("question", "Une question sur E-Carnet"),
        ("patient", "Je suis patient : besoin d’aide"),
        ("professional", "Je suis professionnel de santé"),
        ("establishment", "Ouvrir un espace établissement"),
        ("problem", "Signaler un problème"),
        ("privacy", "Mes données personnelles"),
        ("partnership", "Partenariat ou presse"),
        ("other", "Autre demande"),
    )
    CONTACT_KIND_CHOICES = (("email", "E-mail"), ("phone", "Téléphone"))
    STATUS_CHOICES = (("new", "Nouveau"), ("in_progress", "En cours"), ("resolved", "Traité"))

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    first_name = models.CharField("prénom", max_length=80)
    last_name = models.CharField("nom", max_length=80)
    contact_kind = models.CharField("type de coordonnée", max_length=10, choices=CONTACT_KIND_CHOICES)
    contact_value = models.CharField("coordonnée", max_length=254)
    subject = models.CharField("objet", max_length=20, choices=SUBJECT_CHOICES)
    message = models.TextField(max_length=2000)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="new", db_index=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-submitted_at",)
        verbose_name = "message de contact"
        verbose_name_plural = "messages de contact"

    def __str__(self):
        return f"Contact {self.subject} · {self.submitted_at:%Y-%m-%d %H:%M}"


class ProductSurveyResponse(models.Model):
    APPRECIATED_CHOICES = (
        ("organized_carnet", "Carnet clair et bien organisé"),
        ("consultation_preparation", "Préparation des consultations"),
        ("access_control", "Contrôle des accès et confidentialité"),
        ("history_traceability", "Historique et traçabilité"),
        ("design", "Interface et design"),
        ("health_content", "Qualité des informations du carnet"),
    )
    PAIN_POINT_CHOICES = (
        ("navigation", "Navigation / ergonomie"),
        ("form_fields", "Champs trop nombreux ou manquants"),
        ("features", "Fonctionnalités difficiles à utiliser"),
        ("clarity", "Consignes ou libellés peu clairs"),
        ("performance", "Lenteur ou problèmes techniques"),
        ("none", "Rien pour le moment"),
    )

    visitor = models.OneToOneField(AnonymousVisitor, on_delete=models.CASCADE, related_name="product_survey")
    rating = models.PositiveSmallIntegerField()
    appreciated = models.JSONField(default=list)
    pain_points = models.JSONField(default=list)
    improvement_suggestion = models.TextField(max_length=1200, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ("-submitted_at",)
        verbose_name = "réponse au questionnaire produit"
        verbose_name_plural = "réponses au questionnaire produit"

    def __str__(self):
        return f"Avis produit {self.rating}/5 · {self.submitted_at:%Y-%m-%d %H:%M}"


class VisitorDiscoverySurveyResponse(models.Model):
    PERSONA_CHOICES = (
        ("patient", "Patient"), ("professional", "Professionnel de santé"),
        ("establishment", "Établissement"), ("discovery", "Je découvre E-Carnet"),
    )
    FOUND_CHOICES = (("yes", "Oui"), ("partly", "En partie"), ("no", "Non"))
    BARRIER_CHOICES = (
        ("purpose", "Je ne vois pas encore à quoi ça sert"),
        ("health_privacy", "La confidentialité de mes données m’inquiète"),
        ("pricing", "Le prix n’est pas clair"),
        ("steps", "Les démarches me semblent trop longues"),
        ("none", "Rien pour le moment"),
        ("other", "Autre raison"),
    )

    visitor = models.OneToOneField(AnonymousVisitor, on_delete=models.CASCADE, related_name="discovery_survey")
    persona = models.CharField(max_length=24, choices=PERSONA_CHOICES)
    found_what = models.CharField(max_length=12, choices=FOUND_CHOICES)
    barriers = models.JSONField(default=list)
    missing = models.TextField(max_length=1200, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ("-submitted_at",)
        verbose_name = "réponse au questionnaire visiteurs"
        verbose_name_plural = "réponses au questionnaire visiteurs"


class ProductExperienceSurveyResponse(models.Model):
    APPRECIATED_CHOICES = (
        ("organized_carnet", "Carnet clair et bien organisé"),
        ("consultation_preparation", "Préparation des consultations"),
        ("access_control", "Contrôle des accès et confidentialité"),
        ("history_traceability", "Historique et traçabilité"),
        ("health_content", "Qualité des informations du carnet"),
    )
    PAIN_POINT_CHOICES = (
        ("navigation", "Navigation difficile"),
        ("form_fields", "Champs à revoir"),
        ("features", "Fonctionnalité difficile à utiliser"),
        ("clarity", "Libellés peu clairs"),
        ("performance", "Lenteur ou problème technique"),
        ("none", "Aucun point bloquant"),
    )

    visitor = models.OneToOneField(AnonymousVisitor, on_delete=models.CASCADE, related_name="product_experience_survey")
    ease_rating = models.PositiveSmallIntegerField()
    appreciated = models.JSONField(default=list)
    pain_points = models.JSONField(default=list)
    improvement_suggestion = models.TextField(max_length=1200, blank=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ("-submitted_at",)
        verbose_name = "réponse à l’enquête d’expérience produit"
        verbose_name_plural = "réponses à l’enquête d’expérience produit"


class AccountActionRequest(models.Model):
    REQUEST_TYPES = (("suspension", "Suspension temporaire"), ("deletion", "Suppression du compte"))
    REASONS = (
        ("not_needed", "Je n’ai plus besoin du compte"),
        ("duplicate", "J’ai un autre compte"),
        ("privacy", "Motif lié à la confidentialité"),
        ("experience", "Mon expérience ne correspond pas à mes besoins"),
        ("other", "Autre motif"),
    )
    STATUSES = (
        ("new", "Nouvelle"), ("in_review", "En cours d’examen"),
        ("resolved", "Traitée"), ("rejected", "Refusée"),
    )

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="account_action_requests")
    request_type = models.CharField(max_length=16, choices=REQUEST_TYPES)
    suspension_days = models.PositiveSmallIntegerField(null=True, blank=True)
    reason = models.CharField(max_length=24, choices=REASONS, blank=True)
    details = models.TextField(max_length=1200, blank=True)
    status = models.CharField(max_length=16, choices=STATUSES, default="new", db_index=True)
    submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="reviewed_account_action_requests")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    # Suspension demandée par la personne : elle prend effet tout de suite. `suspended_until` est la fin prévue ; `lifted_at` se remplit quand
    # le compte est rouvert (à l'échéance, à la prochaine connexion, ou par l'équipe).
    suspended_until = models.DateTimeField(null=True, blank=True)
    lifted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-submitted_at",)
        indexes = [models.Index(fields=("status", "submitted_at"), name="identity_acctreq_status_dt")]
        verbose_name = "demande de gestion de compte"
        verbose_name_plural = "demandes de gestion de compte"

    def __str__(self):
        return f"{self.get_request_type_display()} · {self.user_id} · {self.get_status_display()}"


class OperationalIncident(models.Model):
    SEVERITY_CHOICES = (("info", "Information"), ("warning", "Avertissement"), ("major", "Majeur"), ("critical", "Critique"))
    CATEGORY_CHOICES = (("api", "API"), ("database", "Base de données"), ("cache", "Cache"), ("storage", "Stockage"), ("backup", "Sauvegarde"), ("email", "E-mail"), ("security", "Sécurité"))
    STATUS_CHOICES = (("open", "Ouvert"), ("acknowledged", "Reconnu"), ("resolved", "Résolu"))

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    incident_key = models.CharField(max_length=160, unique=True)
    severity = models.CharField(max_length=16, choices=SEVERITY_CHOICES, default="warning")
    category = models.CharField(max_length=24, choices=CATEGORY_CHOICES)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="open", db_index=True)
    summary = models.CharField(max_length=240)
    first_seen_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField(auto_now=True)
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    acknowledged_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="acknowledged_operational_incidents")
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolution_note = models.CharField(max_length=500, blank=True)

    class Meta:
        ordering = ("status", "-last_seen_at")
        indexes = [models.Index(fields=("status", "severity", "last_seen_at"))]

    def __str__(self):
        return f"{self.severity} · {self.category} · {self.incident_key}"


class MonitoringWebhookEvent(models.Model):
    """Identifiant technique déjà accepté, pour rendre le webhook idempotent entre processus."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    event_id = models.UUIDField(unique=True, editable=False, db_index=True)
    received_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ("-received_at",)
        verbose_name = "événement de webhook de monitoring"
        verbose_name_plural = "événements de webhook de monitoring"

    def __str__(self):
        return f"Événement de monitoring {self.event_id}"


class LoginEvent(models.Model):
    """Journal des connexions (console → Utilisateurs). Il ne garde ni adresse IP, ni appareil, ni texte saisi : seulement qui (si le compte existe),
    le résultat, le moyen utilisé et l'heure. Les anciennes lignes sont supprimées par `cleanup_login_events` (90 jours)."""
    OUTCOMES = (("success", "Connexion réussie"), ("failure", "Échec de connexion"), ("blocked", "Compte suspendu ou désactivé"))
    METHODS = (("password", "Mot de passe"), ("oauth", "Compte Google, Facebook ou Apple"))

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="login_events")
    outcome = models.CharField(max_length=10, choices=OUTCOMES)
    method = models.CharField(max_length=10, choices=METHODS, default="password")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("outcome", "created_at"), name="identity_loginevt_out_dt")]
        verbose_name = "événement de connexion"
        verbose_name_plural = "événements de connexion"

    def __str__(self):
        return f"{self.get_outcome_display()} · {self.user_id} · {self.created_at:%d/%m/%Y %H:%M}"


class PlatformPilot(models.Model):
    """Niveau de pilote de la plateforme : une seule ligne (pk = 1), réglée par le superadministrateur dans la console (onglet « Pilotage »).

    Pilote 1 : la consultation de bout en bout ; pilote 2 : le suivi au quotidien et la famille ; pilote 3 : toute l'application.
    Sans ligne, le niveau vient de `ECARNET_PILOT_LEVEL` (3 par défaut). Le catalogue des fonctions et leur niveau sont dans `pilot.py`.
    Baisser le niveau cache des fonctions sans rien supprimer : en le remontant, les données réapparaissent."""
    LEVELS = ((1, "Pilote 1 — la consultation"), (2, "Pilote 2 — le suivi et la famille"), (3, "Pilote 3 — toute l’application"))

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    level = models.PositiveSmallIntegerField(choices=LEVELS, default=3, validators=[MinValueValidator(1), MaxValueValidator(3)])
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        verbose_name = "niveau de pilote"
        verbose_name_plural = "niveau de pilote"

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)
        from .pilot import clear_pilot_cache
        clear_pilot_cache()

    def __str__(self):
        return self.get_level_display()
