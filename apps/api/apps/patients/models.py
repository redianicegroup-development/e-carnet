import hashlib
import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class PatientProfile(models.Model):
    """Dossier patient, détenu par un compte ou géré par un représentant."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.CASCADE, related_name="patient_profile")
    first_name = models.CharField(max_length=80, blank=True)
    last_name = models.CharField(max_length=80, blank=True)
    phone = models.CharField(max_length=32, blank=True)
    birth_date = models.DateField(null=True, blank=True)
    gender = models.CharField(max_length=24, blank=True, default="", choices=(("female", "Femme"), ("male", "Homme"), ("other", "Autre"), ("prefer_not_to_say", "Préfère ne pas préciser")))
    address = models.CharField(max_length=240, blank=True)
    # Facultative : reprise de la couverture du carnet papier. Aucune ethnie : donnée sensible sans utilité clinique ici.
    profession = models.CharField(max_length=120, blank=True)
    coverage_provider = models.CharField(max_length=160, blank=True)
    coverage_number = models.CharField(max_length=80, blank=True)
    coverage_expiry = models.DateField(null=True, blank=True)
    # Photo de profil d'un enfant représenté (un titulaire garde la sienne sur son compte) : voir apps/patients/avatars.py.
    avatar_url = models.URLField(max_length=500, blank=True)
    avatar_data = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at",)

    def display_first_name(self):
        return self.first_name or (self.user.first_name if self.user_id else "")

    def display_last_name(self):
        return self.last_name or (self.user.last_name if self.user_id else "")


class PatientAccessSummaryPreference(models.Model):
    """Préférence explicite du patient pour le résumé périodique des accès."""
    FREQUENCY_CHOICES = (("disabled", "Désactivé"), ("weekly", "Hebdomadaire"), ("monthly", "Mensuel"))
    patient = models.OneToOneField(PatientProfile, on_delete=models.CASCADE, related_name="access_summary_preference")
    frequency = models.CharField(max_length=16, choices=FREQUENCY_CHOICES, default="disabled")
    last_sent_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)


class PatientRepresentation(models.Model):
    """Lien explicite et révocable entre un compte représentant et un dossier patient."""
    RELATION_CHOICES = (
        ("child", "Enfant"),
        ("parent", "Parent"),
        ("grandparent", "Grand-parent"),
        ("other", "Autre proche"),
    )
    STATUS_CHOICES = (
        ("active", "Actif"),
        ("revoked", "Révoqué"),
        ("transferred", "Transféré au titulaire"),
        ("deleted", "Supprimé"),
    )
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    guardian = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="patient_representations")
    patient = models.ForeignKey(PatientProfile, on_delete=models.PROTECT, related_name="representations")
    relationship = models.CharField(max_length=20, choices=RELATION_CHOICES)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="active")
    # Suppression du profil par le représentant (apps/patients/child_deletion.py) : motif choisi, précision pour « Autre motif », date.
    deletion_reason = models.CharField(max_length=24, blank=True)
    deletion_details = models.TextField(max_length=1200, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("guardian", "patient"), name="unique_guardian_patient_representation"),
            models.UniqueConstraint(
                fields=("patient",),
                condition=models.Q(status="active"),
                name="unique_active_patient_representation",
            ),
        ]
        ordering = ("created_at",)


class RepresentationTransferRequest(models.Model):
    """Demande de transfert de titulaire, avec examen humain avant tout changement."""
    STATUS_CHOICES = (("pending", "En attente"), ("approved", "Approuvée"), ("rejected", "Refusée"))
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    representation = models.ForeignKey(PatientRepresentation, on_delete=models.PROTECT, related_name="transfer_requests")
    applicant = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="representation_transfer_requests")
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="pending")
    age_verified = models.BooleanField(default=False)
    identity_verified = models.BooleanField(default=False)
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="reviewed_representation_transfers")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=("representation",),
                condition=models.Q(status="pending"),
                name="unique_pending_representation_transfer",
            ),
        ]
        ordering = ("-created_at",)


class TrustedContactDelegation(models.Model):
    """Délégation adulte, distincte d'une représentation légale."""
    RELATION_CHOICES = (
        ("conjoint", "Conjoint·e"),
        ("enfant_adulte", "Enfant adulte"),
        ("parent", "Parent"),
        ("ami", "Ami·e"),
        ("autre", "Autre"),
    )
    STATUS_CHOICES = (
        ("pending", "En attente"),
        ("active", "Active"),
        ("declined", "Refusée"),
        ("revoked", "Révoquée"),
        ("expired", "Expirée"),
    )
    SCOPE_EMERGENCY_CARD = "emergency_card"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    patient = models.ForeignKey(PatientProfile, on_delete=models.PROTECT, related_name="trusted_contact_delegations")
    delegate = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="trusted_contact_delegations")
    invited_email = models.EmailField()
    relationship_label = models.CharField(max_length=24, choices=RELATION_CHOICES)
    scopes = models.JSONField(default=list)
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="pending")
    token_hash = models.CharField(max_length=64, unique=True)
    invitation_expires_at = models.DateTimeField()
    requested_duration_days = models.PositiveSmallIntegerField(default=30)
    accepted_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=("patient", "invited_email"),
                condition=models.Q(status__in=("pending", "active")),
                name="unique_pending_active_trusted_email",
            ),
        ]
        indexes = [
            models.Index(fields=("patient", "status")),
            models.Index(fields=("delegate", "status")),
            models.Index(fields=("invited_email", "status")),
        ]

    @staticmethod
    def digest(raw_token):
        return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

    @property
    def is_active_now(self):
        return self.status == "active" and bool(self.expires_at and self.expires_at > timezone.now())


class ClinicalDeclaration(models.Model):
    """Déclaration patient dont la provenance initiale reste visible."""
    KIND_CHOICES = (("antecedent", "Antécédent"), ("allergy", "Allergie"), ("treatment", "Traitement"), ("blood_group", "Groupe sanguin"), ("city", "Ville"), ("emergency_contact", "Contact d’urgence"), ("height", "Taille"), ("weight", "Poids"), ("surgery", "Intervention chirurgicale"), ("implant", "Implant ou dispositif médical"), ("other_medical", "Autre information médicale"))
    # Une seule valeur active à la fois : la nouvelle remplace l’ancienne (qui reste dans l’historique, annulée).
    SINGLETON_KINDS = ("blood_group", "city", "emergency_contact", "height", "weight")
    STATUS_CHOICES = (("declared", "Déclaré par le patient"), ("cancelled", "Annulé avec historique"))
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    patient = models.ForeignKey(PatientProfile, on_delete=models.CASCADE, related_name="declarations")
    kind = models.CharField(max_length=24, choices=KIND_CHOICES)
    label = models.CharField(max_length=160)
    details = models.TextField(blank=True, max_length=2000)
    event_date = models.DateField(null=True, blank=True)  # date de l'événement déclaré (intervention, pose d'implant…)
    status = models.CharField(max_length=24, choices=STATUS_CHOICES, default="declared")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-updated_at",)
        constraints = [models.UniqueConstraint(fields=("patient", "kind", "label"), name="unique_patient_declaration")]


class PatientEmergencyCard(models.Model):
    """Carte d’urgence facultative, publiée uniquement par QR à la demande du patient.

    Depuis le 13/12/2026 (audit A02) l'API n'active plus le QR : on ne peut que le couper, et un QR coupé ne redevient jamais valable.
    `qr_version` reste dans le jeton signé (les QR déjà actifs continuent de valoir) ; il servait à émettre un nouveau jeton à
    chaque réactivation, ce qui n'arrive plus. Le QR ne contient aucune donnée,
    seulement l’identifiant de la carte signé ; ce que le scan affiche est lu en direct dans le carnet, donc toute mise à
    jour est immédiate. La ville et le contact d’urgence sont des déclarations du carnet (`city`, `emergency_contact`) ;
    `city`, `contact_name`, `contact_phone` et `offline_declaration_ids` ci-dessous sont des colonnes héritées, conservées
    pour pouvoir revenir en arrière et à retirer dans une migration ultérieure."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    patient = models.OneToOneField(PatientProfile, on_delete=models.CASCADE, related_name="emergency_card")
    city = models.CharField(max_length=120, blank=True)
    contact_name = models.CharField(max_length=120, blank=True)
    contact_phone = models.CharField(max_length=32, blank=True)
    offline_declaration_ids = models.JSONField(default=list)
    qr_enabled = models.BooleanField(default=False)
    qr_version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
