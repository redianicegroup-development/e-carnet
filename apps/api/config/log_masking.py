"""Masquage des jetons dans les journaux d'accès de gunicorn (audit A02).

Le jeton de la carte d'urgence est dans le chemin de l'URL publique. Le format de journal
(`%(U)s`) l'écrivait en clair dans les journaux de l'hébergeur : quiconque lisait un journal
pouvait ouvrir la carte. Ce module remplace le jeton par `***` avant l'écriture de la ligne.
"""
import re

from gunicorn.glogging import Logger

# Chaque motif garde le préfixe de la route (utile au diagnostic) et masque le segment secret.
_SECRET_SEGMENTS = (
    re.compile(r"(/emergency-card/qr/)[^/\s?#]+"),
)
# Atomes gunicorn qui peuvent contenir le chemin ou l'adresse d'origine d'une requête.
_ATOMS_WITH_PATH = ("U", "r", "f", "{referer}i")


def mask_secret_path(value):
    if not isinstance(value, str):
        return value
    for pattern in _SECRET_SEGMENTS:
        value = pattern.sub(r"\1***", value)
    return value


class MaskingLogger(Logger):
    def atoms(self, resp, req, environ, request_time):
        atoms = super().atoms(resp, req, environ, request_time)
        for key in _ATOMS_WITH_PATH:
            if key in atoms:
                atoms[key] = mask_secret_path(atoms[key])
        return atoms
