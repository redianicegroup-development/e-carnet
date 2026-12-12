"""Masquage d'adresses e-mail pour les réponses publiques (audit A17)."""


def mask_email(email):
    """`awa.kone@example.ci` -> `a***@example.ci` : assez pour reconnaître son adresse, pas pour la révéler à qui détient un lien."""
    local, _, domain = (email or "").partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"
