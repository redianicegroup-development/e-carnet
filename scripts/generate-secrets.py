#!/usr/bin/env python3
"""Génère de nouvelles valeurs pour les secrets que VOUS fabriquez (audit A01). Rien n'est écrit sur disque, rien n'est envoyé.

    python scripts/generate-secrets.py

Les valeurs s'affichent dans le terminal : copiez-les dans le tableau de bord Render (Environment), puis effacez l'écran. Le script refuse de
tourner si sa sortie est redirigée vers un fichier ou un journal (`> fichier`, `| tee`), pour qu'aucun secret ne se retrouve écrit par accident ;
`--allow-redirect` lève ce garde-fou (déconseillé).

Ne couvre PAS les secrets qu'un fournisseur émet : mot de passe de la base (Neon), clé et secret Cloudinary, mot de passe d'application Google (SMTP),
clé Resend, secret client Google. Pour la paire VAPID : python apps/api/scripts/generate-vapid-keys.py. Voir Lot6_mode_emploi_2026-12-10.md.
"""
import secrets
import string
import sys

PASSWORD_ALPHABET = string.ascii_letters + string.digits + "-_.:+=@"  # sans guillemet ni $ ni ! : sûr à coller dans un tableau de bord ou un fichier .env


def password(length=32):
    while True:
        value = "".join(secrets.choice(PASSWORD_ALPHABET) for _ in range(length))
        if any(c.islower() for c in value) and any(c.isupper() for c in value) and any(c.isdigit() for c in value) and any(c in "-_.:+=@" for c in value):
            return value


def admin_path():
    word = "".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(14))
    return f"gestion-{word}/"


def generate():
    """Retourne [(nom de variable, valeur, remarque)]. Séparé de l'affichage pour être testable."""
    return [
        ("DJANGO_SECRET_KEY", secrets.token_urlsafe(64), "invalide les sessions, les jetons signés et les QR d'urgence déjà imprimés"),
        ("DJANGO_ADMIN_PASSWORD", password(32), "au moins 20 caractères exigés ; ne sert qu'à la création du superadmin (à changer ensuite dans la console)"),
        ("ECARNET_OPS_PORTAL_ID", f"ops-{secrets.token_hex(4)}", "identifiant du portail de surveillance (pas un secret, mais à ne pas deviner)"),
        ("ECARNET_OPS_PORTAL_SECRET", secrets.token_urlsafe(32), "24 caractères au moins exigés"),
        ("ECARNET_MONITOR_WEBHOOK_SECRET", secrets.token_urlsafe(32), "seulement si le webhook de supervision est utilisé ; à redonner à l'outil de supervision"),
        ("DJANGO_ADMIN_PATH", admin_path(), "adresse de la console d'administration (audit A09) ; notez-la, elle n'est plus devinable"),
    ]


def main(argv):
    if not sys.stdout.isatty() and "--allow-redirect" not in argv:
        print("Refusé : la sortie n'est pas un terminal (redirection ou journal). Lancez le script directement, ou ajoutez --allow-redirect si vous savez pourquoi.", file=sys.stderr)
        return 2
    print("# Nouvelles valeurs : à copier dans Render > Environment, puis effacer cet écran. Rien n'est enregistré.\n")
    for name, value, note in generate():
        print(f"{name}={value}\n    # {note}")
    print("\n# À obtenir chez les fournisseurs (le script ne peut pas les créer) :")
    for line in (
        "DATABASE_URL : réinitialiser le mot de passe du rôle dans Neon, puis recopier la nouvelle chaîne de connexion",
        "CLOUDINARY_API_KEY et CLOUDINARY_API_SECRET : regénérer la paire dans Cloudinary",
        "EMAIL_HOST_PASSWORD : révoquer l'ancien mot de passe d'application Google, en créer un autre (une seule déclaration de la variable)",
        "Clé Resend : révoquer puis recréer (si elle est utilisée)",
        "GOOGLE_CLIENT_SECRET : réinitialiser le secret du client OAuth dans la console Google",
        "ECARNET_VAPID_PRIVATE_KEY et ECARNET_VAPID_PUBLIC_KEY : python apps/api/scripts/generate-vapid-keys.py (les appareils devront se réabonner)",
    ):
        print(f"  - {line}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
