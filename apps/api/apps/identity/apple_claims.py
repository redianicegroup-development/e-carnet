"""Contrôle des déclarations (claims) d'un jeton d'identité Apple (audit A20).

La signature du jeton est vérifiée par la bibliothèque JWT avec les clés publiques d'Apple. Cela prouve qu'Apple l'a émis, pas qu'il nous est destiné :
sans contrôle de l'émetteur, du destinataire et du nonce, un jeton émis par Apple pour UNE AUTRE application, ou rejoué, serait accepté. Ce module
fait ces contrôles, sans dépendance, pour qu'ils restent testables.
"""
import secrets
import time

APPLE_ISSUER = "https://appleid.apple.com"


class AppleClaimsError(ValueError):
    """Le jeton Apple n'est pas valable pour cette connexion."""


def check_apple_claims(claims, client_id, nonce, now=None):
    if not client_id:
        raise AppleClaimsError("Identifiant client Apple absent.")
    if not nonce:
        raise AppleClaimsError("Le nonce de cette connexion est absent.")
    if claims.get("iss") != APPLE_ISSUER:
        raise AppleClaimsError("Émetteur du jeton Apple inattendu.")
    audience = claims.get("aud")
    audiences = [audience] if isinstance(audience, str) else list(audience or [])
    if client_id not in audiences:
        raise AppleClaimsError("Ce jeton Apple n'a pas été émis pour cette application.")
    if not claims.get("sub"):
        raise AppleClaimsError("Jeton Apple sans identifiant.")
    expires = claims.get("exp")
    if isinstance(expires, bool) or not isinstance(expires, (int, float)) or expires <= (time.time() if now is None else now):
        raise AppleClaimsError("Jeton Apple expiré.")
    if not secrets.compare_digest(str(claims.get("nonce") or ""), str(nonce)):
        raise AppleClaimsError("Le nonce du jeton Apple ne correspond pas à cette connexion.")
