"""Retire les questions de récupération en texte libre (audit A07 a).

La récupération n'accepte plus qu'une liste fermée de questions : une question libre se distinguait du leurre et prouvait
qu'un compte existait. Les comptes créés avant ce changement peuvent encore en avoir une. Cette commande les repère ; avec
`--apply` elle efface leur question et leur réponse, et ces personnes la reconfigurent à leur prochaine connexion.

Sans `--apply`, rien n'est modifié (simulation)."""
from django.core.management.base import BaseCommand

from apps.identity.models import AccountProfile
from apps.identity.recovery import PRESET_QUESTIONS


class Command(BaseCommand):
    help = "Repère (et avec --apply efface) les questions de récupération qui ne sont pas dans la liste fermée."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Effacer réellement ces questions (par défaut : simulation).")

    def handle(self, *args, **options):
        legacy = AccountProfile.objects.exclude(recovery_question="").exclude(recovery_question__in=PRESET_QUESTIONS)
        count = legacy.count()
        if not options["apply"]:
            self.stdout.write(f"Simulation : {count} compte(s) ont une question libre. Relancez avec --apply pour l'effacer.")
            return
        legacy.update(recovery_question="", recovery_answer_hash="", recovery_failures=0, recovery_locked_until=None)
        self.stdout.write(f"{count} question(s) libre(s) effacée(s). Ces comptes reconfigureront leur récupération.")
