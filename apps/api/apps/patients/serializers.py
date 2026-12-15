from datetime import date
import re

from rest_framework import serializers
from .models import ClinicalDeclaration, PatientEmergencyCard, PatientProfile
from .allergy_rules import ALLERGY_NEGATION_MESSAGE, is_allergy_state, looks_like_allergy_negation

PHONE_PATTERN = re.compile(r"^\+?[0-9][0-9 ().\-]{4,30}$")


class PatientProfileSerializer(serializers.ModelSerializer):
    first_name = serializers.SerializerMethodField()
    last_name = serializers.SerializerMethodField()

    class Meta:
        model = PatientProfile
        fields = ("id", "first_name", "last_name", "phone", "birth_date", "gender", "address", "profession", "coverage_provider", "coverage_number", "coverage_expiry", "created_at", "updated_at")
        read_only_fields = ("id", "first_name", "last_name", "created_at", "updated_at")

    def validate_birth_date(self, value):
        # Modifiable depuis « Mes informations personnelles » (patient, professionnel, laboratoire) : une date vraisemblable, vide acceptée.
        if value is not None and (value > date.today() or value.year < 1900):
            raise serializers.ValidationError("Entrez une date de naissance valide : ni dans le futur, ni avant 1900.")
        return value

    def get_first_name(self, obj):
        return obj.display_first_name()

    def get_last_name(self, obj):
        return obj.display_last_name()


class ClinicalDeclarationSerializer(serializers.ModelSerializer):
    provenance = serializers.SerializerMethodField()

    class Meta:
        model = ClinicalDeclaration
        fields = ("id", "kind", "label", "details", "status", "provenance", "created_at", "updated_at")
        read_only_fields = ("id", "status", "provenance", "created_at", "updated_at")

    def get_provenance(self, _obj):
        return {"code": "declared", "label": "Déclaré par le patient"}

    def validate(self, attrs):
        kind = attrs.get("kind", getattr(self.instance, "kind", None))
        label = attrs.get("label", getattr(self.instance, "label", ""))
        if kind == "allergy":
            # UX-01 : « Aucune allergie » / « Je ne sais pas » sont des choix (libellés exacts), pas des phrases à taper.
            if is_allergy_state(label):
                attrs["label"] = str(label).strip()
                attrs["details"] = ""
            elif looks_like_allergy_negation(label):
                raise serializers.ValidationError({"label": ALLERGY_NEGATION_MESSAGE})
        if kind == "blood_group" and label not in {"A+", "A−", "B+", "B−", "AB+", "AB−", "O+", "O−", "Inconnu"}:
            raise serializers.ValidationError({"label": "Choisissez un groupe sanguin valide."})
        if kind in {"height", "weight"}:
            from decimal import Decimal, InvalidOperation
            try:
                value = Decimal(str(label).replace(",", "."))
            except (InvalidOperation, TypeError):
                raise serializers.ValidationError({"label": "Saisissez une valeur numérique valide."})
            lower, upper = (Decimal("30"), Decimal("250")) if kind == "height" else (Decimal("1"), Decimal("500"))
            if not value.is_finite() or not lower <= value <= upper:
                raise serializers.ValidationError({"label": "La valeur doit être dans une plage réaliste."})
            attrs["label"] = format(value.normalize(), "f")
            attrs["details"] = ""
        if kind == "city":
            if len(label.strip()) > 120:
                raise serializers.ValidationError({"label": "La ville ne peut pas dépasser 120 caractères."})
            attrs["details"] = ""
        if kind == "emergency_contact":
            phone = str(attrs.get("details", getattr(self.instance, "details", ""))).strip()
            if len(label.strip()) > 120:
                raise serializers.ValidationError({"label": "Le nom du contact ne peut pas dépasser 120 caractères."})
            if not PHONE_PATTERN.match(phone):
                raise serializers.ValidationError({"details": "Saisissez un numéro de téléphone valide (chiffres, espaces, + au début)."})
            attrs["details"] = phone
        return attrs


QR_ACTIVATION_CLOSED = "Le QR d’urgence ne peut plus être activé. Seule sa désactivation est possible."


class PatientEmergencyCardSerializer(serializers.ModelSerializer):
    """Seul réglage restant de la carte : couper le QR. Tout le reste vient du carnet.

    L'activation n'existe plus (audit A02, décision du 13/12/2026) : l'interface ne la propose plus, l'API la refuse aussi. Un QR déjà
    actif reste valable jusqu'à ce que son titulaire le coupe, et un QR coupé ne redevient jamais valable : il n'y a donc plus de
    réactivation ni de nouveau jeton à émettre. `qr_version` reste dans le jeton signé pour que les QR déjà imprimés continuent de valoir."""

    class Meta:
        model = PatientEmergencyCard
        fields = ("qr_enabled",)

    def validate_qr_enabled(self, value):
        if value:
            raise serializers.ValidationError(QR_ACTIVATION_CLOSED)
        return value
