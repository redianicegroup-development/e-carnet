import base64
import binascii
from datetime import date
from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework import serializers
from apps.patients.models import PatientProfile
from .models import AccountContext, AccountProfile, AuthIdentity

User = get_user_model()


class RegisterSerializer(serializers.Serializer):
    email = serializers.EmailField()
    password = serializers.CharField(min_length=12, write_only=True)
    first_name = serializers.CharField(max_length=80)
    last_name = serializers.CharField(max_length=80)
    def validate_email(self, value):
        if User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("Inscription impossible avec ces informations. Vérifiez-les ou connectez-vous si vous avez déjà un compte.")  # message générique : pas de confirmation qu'une adresse existe
        return value.lower()
    @transaction.atomic
    def create(self, validated_data):
        email = validated_data["email"]
        user = User.objects.create_user(username=email, email=email, password=validated_data["password"], first_name=validated_data["first_name"], last_name=validated_data["last_name"])
        AccountProfile.objects.create(user=user)
        AccountContext.objects.create(user=user, role="patient", is_active=True)
        return user


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True)

    def validate_email(self, value):
        return value.strip().casefold()


class AccountSerializer(serializers.Serializer):
    id = serializers.SerializerMethodField()
    email = serializers.EmailField()
    first_name = serializers.CharField()
    last_name = serializers.CharField()
    is_admin = serializers.SerializerMethodField()
    is_privileged = serializers.SerializerMethodField()
    date_joined = serializers.DateTimeField(read_only=True)  # sert au message d'accueil du front (« Bienvenue » pour un compte récent)
    avatar_url = serializers.SerializerMethodField()
    recovery_configured = serializers.SerializerMethodField()
    must_change_password = serializers.SerializerMethodField()
    first_access = serializers.SerializerMethodField()
    auth_identities = serializers.SerializerMethodField()
    contexts = serializers.SerializerMethodField()
    patient_profile = serializers.SerializerMethodField()
    revocation_notices = serializers.SerializerMethodField()
    def get_id(self, obj):
        profile, _ = AccountProfile.objects.get_or_create(user=obj)
        return str(profile.public_id)

    def get_is_admin(self, obj):
        return bool(obj.is_authenticated and obj.is_superuser)

    def get_is_privileged(self, obj):
        return bool(obj.is_authenticated and (obj.is_staff or obj.is_superuser))

    def get_avatar_url(self, obj):
        profile = getattr(obj, "account_profile", None)
        if not profile:
            return ""
        if profile.avatar_data:
            return f"/api/v1/identity/me/avatar/?v={int(profile.updated_at.timestamp())}"
        return profile.avatar_url

    def get_recovery_configured(self, obj):
        profile = getattr(obj, "account_profile", None)
        return bool(profile and profile.recovery_question and profile.recovery_answer_hash)

    def get_must_change_password(self, obj):
        profile = getattr(obj, "account_profile", None)
        return bool(profile and profile.must_change_password)

    def get_first_access(self, obj):
        """Première connexion avec un mot de passe temporaire : de quelle structure l'accès vient d'être accordé (sert au modal de succès)."""
        profile = getattr(obj, "account_profile", None)
        if not (profile and profile.must_change_password):
            return None
        from apps.establishments.models import EstablishmentAdministrator
        admin = EstablishmentAdministrator.objects.filter(user=obj, status="active").select_related("establishment__parent").order_by("-started_at").first()
        if not admin:
            return None
        establishment = admin.establishment
        if establishment.is_laboratory:
            return {"kind": "laboratory", "establishment_name": establishment.name, "parent_name": establishment.parent.name if establishment.parent_id else ""}
        return {"kind": "establishment", "establishment_name": establishment.name, "parent_name": ""}

    def get_revocation_notices(self, obj):
        """Motifs de révocation pas encore lus (rattachement retiré par un établissement, accès de laboratoire retiré) : montrés à la prochaine connexion."""
        from apps.establishments.revocations import pending_revocation_notices
        return pending_revocation_notices(obj)

    def get_auth_identities(self, obj):
        return [{"provider": identity.provider, "display_name": identity.display_name, "avatar_url": identity.avatar_url} for identity in obj.auth_identities.all()]

    def get_contexts(self, obj):
        contexts = [{"role": c.role, "is_active": c.is_active, "onboarding_completed": c.onboarding_completed} for c in obj.account_contexts.all()]
        if any(context["role"] == "establishment" for context in contexts):
            # PRO-21 : le compte d'un laboratoire a son propre espace (/laboratoire). Il n'est « laboratoire » que si TOUS ses rôles actifs
            # d'administrateur sont des laboratoires : un compte qui administre aussi un établissement de soin garde l'espace établissement.
            from apps.establishments.models import EstablishmentAdministrator
            flags = list(EstablishmentAdministrator.objects.filter(user=obj, status="active").values_list("establishment__is_laboratory", flat=True))
            is_laboratory = bool(flags) and all(flags)
            for context in contexts:
                if context["role"] == "establishment":
                    context["is_laboratory"] = is_laboratory
        return contexts

    def get_patient_profile(self, obj):
        profile = getattr(obj, "patient_profile", None)
        return {"completed": bool(profile), "id": str(profile.id) if profile else None}


class EmptyStringAsNullDateField(serializers.DateField):
    """Normalise une date facultative vide, comme le font les formulaires HTML."""
    def run_validation(self, data):
        return super().run_validation(None if data == "" else data)


class PatientOnboardingSerializer(serializers.ModelSerializer):
    birth_date = EmptyStringAsNullDateField(required=False, allow_null=True)
    coverage_expiry = EmptyStringAsNullDateField(required=False, allow_null=True)

    class Meta:
        model = PatientProfile
        fields = ("phone", "birth_date", "gender", "address", "profession", "coverage_provider", "coverage_number", "coverage_expiry")

    def validate_birth_date(self, value):
        # Obligatoire (décision du 17/11/2026), comme le téléphone : le mode invité retrouve une personne par nom + naissance + numéro.
        if value is None:
            raise serializers.ValidationError("La date de naissance est obligatoire.")
        if value > date.today() or value.year < 1900:
            raise serializers.ValidationError("Entrez une date de naissance valide.")
        return value

    def validate_phone(self, value):
        # Obligatoire (décision du 16/11/2026) : le mode invité retrouve un patient sans téléphone par nom + naissance + numéro.
        # Contrôle fait quand le champ est envoyé : une mise à jour partielle qui ne parle pas du téléphone ne le touche pas.
        digits = "".join(char for char in str(value or "") if char.isdigit())
        if not digits:
            raise serializers.ValidationError("Le numéro de téléphone est obligatoire.")
        if len(digits) < 8:
            raise serializers.ValidationError("Entrez un numéro de téléphone valide (8 chiffres au minimum).")
        return value.strip()


class AccountIdentitySerializer(serializers.Serializer):
    first_name = serializers.CharField(max_length=80, required=False)
    last_name = serializers.CharField(max_length=80, required=False)
    avatar_url = serializers.URLField(max_length=500, required=False, allow_blank=True)
    avatar_data = serializers.CharField(max_length=350000, required=False, allow_blank=True, write_only=True)

    def validate_avatar_data(self, value):
        if not value:
            return value
        prefix = "data:image/webp;base64,"
        if not value.startswith(prefix):
            raise serializers.ValidationError("La photo doit être une image WebP valide.")
        try:
            image = base64.b64decode(value[len(prefix):], validate=True)
        except (binascii.Error, ValueError):
            raise serializers.ValidationError("La photo envoyée est invalide.")
        if len(image) > 250 * 1024 or len(image) < 12 or image[:4] != b"RIFF" or image[8:12] != b"WEBP":
            raise serializers.ValidationError("La photo doit être un WebP valide de 250 Ko maximum.")
        return value


class PasswordChangeSerializer(serializers.Serializer):
    # Facultatif seulement juste après une connexion avec le mot de passe temporaire (voir PasswordChangeView).
    current_password = serializers.CharField(max_length=128, write_only=True, trim_whitespace=False, required=False, allow_blank=True, default="")
    new_password = serializers.CharField(min_length=12, max_length=128, write_only=True, trim_whitespace=False)
    first_name = serializers.CharField(max_length=80, required=False, allow_blank=True)
    last_name = serializers.CharField(max_length=80, required=False, allow_blank=True)


class RecoverySetupSerializer(serializers.Serializer):
    question = serializers.CharField(max_length=200, trim_whitespace=True)
    answer = serializers.CharField(max_length=200, write_only=True, trim_whitespace=True)

    def validate_question(self, value):
        # Liste fermée (audit A07 a) : une question libre se distinguait du leurre de la récupération, donc prouvait que le compte existe.
        from .recovery import PRESET_QUESTIONS
        value = value.strip()
        if value not in PRESET_QUESTIONS:
            raise serializers.ValidationError("Choisissez l’une des questions proposées.")
        return value

    def validate(self, attrs):
        answer = " ".join(attrs["answer"].split())
        if not attrs["question"].strip():
            raise serializers.ValidationError({"question": "Choisissez une question."})
        if not answer:
            raise serializers.ValidationError({"answer": "Saisissez une réponse."})
        attrs["question"] = attrs["question"].strip()
        attrs["answer"] = answer
        return attrs


class RecoveryQuestionSerializer(serializers.Serializer):
    email = serializers.EmailField()

    def validate_email(self, value):
        return value.strip().casefold()


class RecoveryResetSerializer(serializers.Serializer):
    email = serializers.EmailField()
    answer = serializers.CharField(max_length=200, write_only=True, trim_whitespace=True)
    new_password = serializers.CharField(min_length=12, max_length=128, write_only=True, trim_whitespace=False)

    def validate_email(self, value):
        return value.strip().casefold()


class LinkedIdentitySerializer(serializers.ModelSerializer):
    class Meta:
        model = AuthIdentity
        fields = ("provider", "display_name", "email", "avatar_url", "created_at", "last_seen_at")
        read_only_fields = fields


class RecoveryAnswerSerializer(serializers.Serializer):
    email = serializers.EmailField()
    answer = serializers.CharField(max_length=200, write_only=True, trim_whitespace=True)

    def validate_email(self, value):
        return value.strip().casefold()
