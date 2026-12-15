from django.db import transaction
from django.utils import timezone
from hashlib import sha256
from xml.etree import ElementTree
from rest_framework.exceptions import ValidationError

from apps.professionals.access import professional_clinical_access_error
from .models import AccessGrant, CareEncounter, Consultation, ConsultationRevision, ExamRequest, GuestConsultation, MedicalDocument, PreConsultationRevision, PrescriptionLine
from .services import SELF_ACCESS_MESSAGE, is_own_patient_file, require_scope
from .pending_services import attach_pending_to_consultation, pending_for_signature
from .vitals import build_consultation_vitals


SEAL_REQUIRED_MESSAGE = "Ajoutez votre signature ou votre cachet avant de valider une consultation."


@transaction.atomic
def validate_consultation(*, professional, data):
    """Termine la consultation : le médecin signe, et la pré-consultation du patient est clôturée du même geste.

    Le patient (ou la personne qui l’aide, souvent un infirmier sans compte) ne fait que préparer un brouillon. C’est la
    signature du médecin qui clôture ce brouillon, le rattache à l’établissement du médecin et crée la consultation :
    tout se met à jour en une seule transaction, ou rien."""
    access_error = professional_clinical_access_error(professional)
    if access_error:
        raise ValidationError(access_error)
    # Pas de consultation sans signature ni cachet : ils sont figés sur la consultation (aucun appel réseau ici, seuls les identifiants sont copiés).
    if not (professional.signature_cloudinary_public_id or professional.stamp_cloudinary_public_id):
        raise ValidationError(SEAL_REQUIRED_MESSAGE)
    establishment = professional.active_establishment
    # Mode invité (médecin sans téléphone) : la consultation a été écrite sur le téléphone du patient, l'accès de 2 h est fermé depuis. La signature
    # ne repose alors plus sur un accès actif, mais sur cette saisie en attente : la même, pour ce médecin, ce patient et cette pré-consultation.
    guest = None
    if data.get("guest_consultation_id"):
        guest = GuestConsultation.objects.select_for_update().filter(id=data["guest_consultation_id"], professional=professional).first()
        if not guest or guest.status != "awaiting_confirmation":
            raise ValidationError("Cette consultation n’est plus à confirmer.")
        if guest.expires_at <= timezone.now():
            # Le statut « expirée » est constaté à la lecture des listes (une écriture ici serait annulée avec la transaction).
            raise ValidationError("Le délai de confirmation est dépassé : cette consultation n’a pas été signée.")
        if str(guest.access_grant_id) != str(data["access_grant_id"]) or str(guest.source_encounter_id) != str(data["source_encounter_id"]):
            raise ValidationError("Cette confirmation ne correspond pas à la consultation rédigée.")
    grant = AccessGrant.objects.select_related("patient", "establishment").filter(id=data["access_grant_id"], professional=professional).first()
    if not grant:
        raise ValidationError("AccessGrant introuvable dans votre périmètre.")
    if is_own_patient_file(professional, grant.patient):
        # Défense en profondeur : une autorisation ne devrait jamais exister sur son propre dossier, mais on ne signe jamais pour soi.
        raise ValidationError(SELF_ACCESS_MESSAGE)
    grant.refresh_expiration()
    if guest:
        if grant.establishment_id != establishment.id:
            raise ValidationError("Cette consultation a été rédigée pour un autre établissement que votre établissement actif.")
        if "preconsultation" not in (grant.scope or []):
            raise ValidationError("Cet accès invité ne couvre pas la consultation.")
    else:
        if grant.status != "active" or grant.establishment_id != establishment.id:
            raise ValidationError("L’AccessGrant n’est plus actif dans votre établissement courant.")
        require_scope(grant, "preconsultation")
    encounter = CareEncounter.objects.select_for_update().filter(id=data["source_encounter_id"], patient=grant.patient).first()
    if not encounter:
        raise ValidationError("Cette pré-consultation n’existe pas pour ce patient.")
    if encounter.status != "draft" or Consultation.objects.filter(source_encounter=encounter).exists():
        raise ValidationError("Cette pré-consultation est déjà clôturée : elle a déjà donné lieu à une consultation.")
    # PRO-21 : une attente de résultats ouverte sur cette pré-consultation bloque la signature « ordinaire ». Seule la reprise de
    # SA consultation (statut « à reprendre », son identifiant fourni) passe ; ses examens viennent alors de l'attente, pas du client.
    pending = pending_for_signature(encounter=encounter, professional=professional, pending_id=data.get("pending_consultation_id"))
    from .svg_sanitizer import sanitize_svg
    legacy_attestation = (data.get("attestation_svg") or "").strip()  # audit A25 : facultatif ; s'il est fourni, il est toujours contrôlé
    attestation = sanitize_svg(legacy_attestation) if legacy_attestation else ""
    signed_at = timezone.now()
    reason = data.get("reason", "").strip() or encounter.reason
    if not reason:
        raise ValidationError("Le motif de consultation est requis.")
    symptoms = data.get("symptoms", "").strip()
    observations = data.get("observations", "").strip()
    # Un client qui ne connaît pas le bloc « symptômes » (clé absente) retrouve la saisie du patient dans les observations.
    if "symptoms" not in data and not observations:
        observations = encounter.observations
    consultation = Consultation.objects.create(
        patient=grant.patient,
        professional=professional,
        establishment=establishment,
        access_grant=grant,
        access_mode=grant.access_mode,
        drafted_at=guest.created_at if guest else None,
        source_encounter=encounter,
        professional_name=f"{professional.user.first_name} {professional.user.last_name}".strip() or professional.professional_title,
        facility_label=establishment.name,
        reason=reason,
        symptoms=symptoms,
        clinical_exam=data.get("clinical_exam", "").strip(),
        diagnosis=data.get("diagnosis", "").strip(),
        observations=observations,
        vitals=build_consultation_vitals(encounter.vitals, data.get("vitals")),
        conclusion=data.get("conclusion", "").strip(),
        care_plan=data.get("care_plan", "").strip(),
        attestation_svg=attestation,
        attestation_svg_hash=sha256(attestation.encode("utf-8")).hexdigest() if attestation else "",
        attestation_signed_at=signed_at,
        signature_asset_id=professional.signature_cloudinary_public_id,
        stamp_asset_id=professional.stamp_cloudinary_public_id,
        establishment_stamp_asset_id=establishment.stamp_cloudinary_public_id,
        establishment_signature_asset_id=establishment.signature_cloudinary_public_id,
        validated_at=signed_at,
    )
    prescription_lines = [
        PrescriptionLine(
            consultation=consultation,
            position=index,
            drug_name=line["drug_name"].strip(),
            dosage=line.get("dosage", "").strip(),
            posology=line["posology"].strip(),
            duration=line.get("duration", "").strip(),
            instructions=line.get("instructions", "").strip(),
        )
        for index, line in enumerate(data.get("prescription_lines", []))
    ]
    exam_requests = []
    used_proofs = set()
    for index, exam in enumerate([] if pending else data.get("requested_exams", [])):
        proof = None
        proof_id = exam.get("proof_document_id")
        if proof_id:
            # La photo doit avoir été envoyée par ce médecin, pour ce patient, et ne servir qu'une fois.
            proof = MedicalDocument.objects.filter(id=proof_id, patient=grant.patient, professional=professional, exam_request_proofs__isnull=True).first()
            if not proof or proof_id in used_proofs:
                raise ValidationError("La photo de la demande d’examen est introuvable ou déjà utilisée.")
            used_proofs.add(proof_id)
        label = (exam.get("label") or "").strip() or "Examen (voir la photo jointe)"
        exam_requests.append(ExamRequest(consultation=consultation, position=index, kind=exam["kind"], label=label, proof_document=proof))
    PrescriptionLine.objects.bulk_create(prescription_lines)
    ExamRequest.objects.bulk_create(exam_requests)
    if pending:
        attach_pending_to_consultation(pending, consultation, now=signed_at)
    if guest:
        guest.status, guest.consultation, guest.resolved_at = "confirmed", consultation, signed_at
        guest.save(update_fields=("status", "consultation", "resolved_at", "updated_at"))
    # Clôture par le médecin : l’établissement vient de la session du médecin, jamais d’un choix du patient.
    encounter.status = "closed"
    encounter.closed_at = signed_at
    encounter.establishment = establishment
    encounter.facility_label = establishment.name
    encounter.save(update_fields=("status", "closed_at", "establishment", "facility_label", "updated_at"))
    PreConsultationRevision.objects.create(encounter=encounter, snapshot={"reason": encounter.reason, "observations": encounter.observations, "vitals": encounter.vitals, "facility_label": encounter.facility_label, "recorded_with_help": encounter.recorded_with_help, "closed_by": "professional", "professional_id": str(professional.id), "access_grant_id": str(grant.id)})
    ConsultationRevision.objects.create(consultation=consultation, snapshot={"reason": consultation.reason, "symptoms": consultation.symptoms, "clinical_exam": consultation.clinical_exam, "diagnosis": consultation.diagnosis, "observations": consultation.observations, "vitals": consultation.vitals, "prescription_lines": [{"drug_name": line.drug_name, "dosage": line.dosage, "posology": line.posology, "duration": line.duration, "instructions": line.instructions} for line in prescription_lines], "requested_exams": [{"kind": exam.kind, "label": exam.label, "proof_document_id": str(exam.proof_document_id) if exam.proof_document_id else None} for exam in exam_requests], "conclusion": consultation.conclusion, "care_plan": consultation.care_plan, "professional_id": str(professional.id), "establishment_id": str(establishment.id), "access_grant_id": str(grant.id), "source_encounter_id": str(encounter.id)})
    return consultation
