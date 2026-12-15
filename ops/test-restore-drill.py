#!/usr/bin/env python3
"""Teste ops/prod-restore-drill.sh avec de faux clients PostgreSQL : garde-fous, comparaison des tables, rapport sans adresse ni donnée (audit A05).

    python ops/test-restore-drill.py
"""
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "ops" / "prod-restore-drill.sh"
SOURCE = "postgres://lecteur:motdepasse-source@hote-a.exemple:5432/src_db?sslmode=require"
TARGET = "postgres://jetable:motdepasse-cible@hote-b.exemple:5432/dst_db?sslmode=require"
ESSENTIALS = ("sed", "tr", "wc", "mktemp", "date", "mkdir", "rm", "dirname", "cat", "head", "bash")

PSQL = r"""#!/usr/bin/env bash
url="$1"; shift
query="${@: -1}"
side=DST; [[ "$url" == *src_db* ]] && side=SRC
case "$query" in
  *"information_schema.tables where table_schema not in"*) echo "${STUB_TARGET_OBJECTS:-0}" ;;
  *"select table_name"*) printf 'alpha\nbeta\n' ;;
  *'count(*) from "alpha"'*) v="STUB_${side}_ALPHA"; echo "${!v:-5}" ;;
  *'count(*) from "beta"'*) v="STUB_${side}_BETA"; [[ "$side" == DST && "${STUB_DST_BETA_MISSING:-}" == 1 ]] && exit 1; echo "${!v:-7}" ;;
  *"max(created_at)"*) echo "2026-12-10 10:00:00+00" ;;
esac
"""
PG_DUMP = r"""#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do [[ "$1" == "--file" ]] && { out="$2"; shift; }; shift; done
echo "contenu-confidentiel" > "$out"; echo "$out" > "$STUB_LOG"
"""
PG_RESTORE = '#!/usr/bin/env bash\n[[ "${STUB_RESTORE_FAIL:-}" == 1 ]] && exit 1\nexit 0\n'


class RestoreDrillTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="drill-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for name in ESSENTIALS:
            found = shutil.which(name)
            if found:
                (self.bin / name).symlink_to(found)
        self.report = self.tmp / "rapport.txt"
        self.log = self.tmp / "dump-path.txt"

    def install(self, **stubs):
        for name, body in stubs.items():
            path = self.bin / name
            path.write_text(body)
            path.chmod(path.stat().st_mode | stat.S_IEXEC)

    def full_stubs(self):
        self.install(psql=PSQL, pg_dump=PG_DUMP, pg_restore=PG_RESTORE)

    def run_drill(self, *args, source=SOURCE, target=TARGET, **extra):
        env = {"PATH": str(self.bin), "ECARNET_DRILL_REPORT": str(self.report), "STUB_LOG": str(self.log), **{k: str(v) for k, v in extra.items()}}
        if source is not None:
            env["ECARNET_DRILL_SOURCE_URL"] = source
        if target is not None:
            env["ECARNET_DRILL_TARGET_URL"] = target
        return subprocess.run([str(self.bin / "bash"), str(SCRIPT), *args], env=env, capture_output=True, text=True)

    def test_missing_postgres_tools_stop_the_script(self):
        result = self.run_drill("--yes")
        self.assertEqual(result.returncode, 2)
        self.assertIn("Outil manquant", result.stderr)

    def test_both_urls_are_required(self):
        self.full_stubs()
        self.assertEqual(self.run_drill("--yes", target=None).returncode, 2)
        self.assertEqual(self.run_drill("--yes", source=None).returncode, 2)

    def test_the_target_can_never_be_the_source(self):
        self.full_stubs()
        same = self.run_drill("--yes", target=SOURCE)
        self.assertEqual(same.returncode, 2)
        rewritten = self.run_drill("--yes", target="postgres://autre:autremdp@hote-a.exemple:5432/src_db")
        self.assertEqual(rewritten.returncode, 2)
        self.assertIn("même base", rewritten.stderr)

    def test_without_confirmation_nothing_runs_and_no_secret_is_printed(self):
        self.full_stubs()
        result = self.run_drill()
        self.assertEqual(result.returncode, 3)
        self.assertNotIn("motdepasse", result.stdout + result.stderr)
        self.assertFalse(self.report.exists())

    def test_a_target_that_is_not_empty_is_refused(self):
        self.full_stubs()
        result = self.run_drill("--yes", STUB_TARGET_OBJECTS=12)
        self.assertEqual(result.returncode, 4)
        self.assertFalse(self.report.exists())

    def test_a_clean_restore_passes_and_the_report_holds_no_secret_or_address(self):
        self.full_stubs()
        result = self.run_drill("--yes")
        self.assertEqual(result.returncode, 0, result.stderr)
        text = self.report.read_text()
        self.assertIn("verdict=PASS", text)
        self.assertIn("table=alpha source=5 target=5 state=OK", text)
        self.assertIn("table=beta source=7 target=7 state=OK", text)
        self.assertIn("tables_compared=2", text)
        self.assertRegex(text, r"restore_seconds=\d+")
        for secret in ("motdepasse", "hote-a", "hote-b", "lecteur", "jetable", "contenu-confidentiel"):
            self.assertNotIn(secret, text + result.stdout + result.stderr)

    def test_the_backup_file_is_deleted_whatever_happens(self):
        self.full_stubs()
        self.run_drill("--yes")
        dump = Path(self.log.read_text().strip())
        self.assertFalse(dump.exists(), "la sauvegarde (toutes les données) ne doit pas rester sur le disque")
        self.run_drill("--yes", STUB_RESTORE_FAIL=1)
        self.assertFalse(Path(self.log.read_text().strip()).exists())

    def test_fewer_rows_than_the_source_is_tolerated_but_more_or_missing_fails(self):
        self.full_stubs()
        live = self.run_drill("--yes", STUB_DST_ALPHA=4)
        self.assertEqual(live.returncode, 0)
        self.assertIn("state=WRITES_DURING_DUMP", self.report.read_text())
        self.report.unlink()
        more = self.run_drill("--yes", STUB_DST_ALPHA=9)
        self.assertEqual(more.returncode, 1)
        self.assertIn("state=TARGET_HAS_MORE", self.report.read_text())
        self.report.unlink()
        missing = self.run_drill("--yes", STUB_DST_BETA_MISSING=1)
        self.assertEqual(missing.returncode, 1)
        self.assertIn("state=MISSING", self.report.read_text())

    def test_a_failed_restore_gives_no_pass(self):
        self.full_stubs()
        result = self.run_drill("--yes", STUB_RESTORE_FAIL=1)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.report.exists() and "verdict=PASS" in self.report.read_text())


if __name__ == "__main__":
    unittest.main()
