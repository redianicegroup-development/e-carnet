#!/usr/bin/env bash
# Exercice de restauration sur une vraie base (audit A05) : sauvegarde la base SOURCE, la restaure dans une base CIBLE jetable, compare les lignes
# de chaque table et mesure les durées. Le rapport ne contient que des noms de tables et des nombres : aucune donnée, aucune adresse de connexion.
#
#   ECARNET_DRILL_SOURCE_URL=postgres://…  (la base à sauvegarder ; un rôle en lecture seule suffit)
#   ECARNET_DRILL_TARGET_URL=postgres://…  (une base VIDE et jetable : une branche Neon, un PostgreSQL local, jamais la production)
#   bash ops/prod-restore-drill.sh --yes
#
# Sans --yes, le script annonce ce qu'il ferait et s'arrête. La cible doit être vide. La sauvegarde (toutes les données) est écrite dans un dossier
# temporaire privé, supprimé à la fin quoi qu'il arrive.
# Codes de sortie : 0 réussi · 1 échec de la comparaison ou d'une étape · 2 configuration ou outil manquant · 3 confirmation absente · 4 cible non vide.
set -euo pipefail
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_URL="${ECARNET_DRILL_SOURCE_URL:-}"
TARGET_URL="${ECARNET_DRILL_TARGET_URL:-}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT="${ECARNET_DRILL_REPORT:-$ROOT_DIR/reports/restore-drill-$STAMP.txt}"
CONFIRMED=false
[[ "${1:-}" == "--yes" ]] && CONFIRMED=true

fail() { echo "$1" >&2; exit "${2:-1}"; }

for tool in pg_dump pg_restore psql; do
  command -v "$tool" >/dev/null 2>&1 || fail "Outil manquant : $tool (installez les clients PostgreSQL)." 2
done
[[ -n "$SOURCE_URL" && -n "$TARGET_URL" ]] || fail "ECARNET_DRILL_SOURCE_URL et ECARNET_DRILL_TARGET_URL sont requis." 2
[[ "$SOURCE_URL" != "$TARGET_URL" ]] || fail "Refus : la cible est identique à la source." 2

# Host et base de chaque adresse (sans identifiants) : on refuse de restaurer dans la même base, même écrite autrement.
location() { sed -E 's#^postgres(ql)?://([^@/]+@)?([^/:?]+)(:[0-9]+)?/([^?]+).*#\3/\5#' <<<"$1"; }
[[ "$(location "$SOURCE_URL")" != "$(location "$TARGET_URL")" ]] || fail "Refus : la cible désigne la même base que la source." 2

if [[ "$CONFIRMED" != true ]]; then
  echo "Simulation. Ce script va : 1) sauvegarder la base source ; 2) la restaurer dans la base cible ; 3) comparer les tables ; 4) écrire $REPORT."
  echo "La cible doit être VIDE et jetable. Relancez avec --yes pour confirmer."
  exit 3
fi

sql() { psql "$1" -X -A -t -v ON_ERROR_STOP=1 -c "$2"; }

objects="$(sql "$TARGET_URL" "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')" | tr -d '[:space:]')"
[[ "$objects" == "0" ]] || fail "Refus : la base cible contient déjà $objects table(s). Utilisez une base vide." 4

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$(dirname "$REPORT")"

started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
t0=$(date +%s)
pg_dump --format=custom --no-owner --no-privileges --file "$WORK/db.dump" "$SOURCE_URL"
t1=$(date +%s)
size="$(wc -c < "$WORK/db.dump" | tr -d '[:space:]')"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$TARGET_URL" "$WORK/db.dump"
t2=$(date +%s)

verdict=PASS
lines=()
while IFS= read -r table; do
  [[ -n "$table" ]] || continue
  src="$(sql "$SOURCE_URL" "select count(*) from \"$table\"" | tr -d '[:space:]')"
  dst="$(sql "$TARGET_URL" "select count(*) from \"$table\"" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ -z "$dst" ]]; then state=MISSING; verdict=FAIL
  elif (( dst == src )); then state=OK
  elif (( dst < src )); then state=WRITES_DURING_DUMP   # des écritures ont eu lieu pendant la sauvegarde : attendu sur une base vivante
  else state=TARGET_HAS_MORE; verdict=FAIL
  fi
  lines+=("table=$table source=$src target=${dst:-absent} state=$state")
done < <(sql "$SOURCE_URL" "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1")

last_src="$(sql "$SOURCE_URL" "select coalesce(max(created_at)::text,'') from audit_auditevent" 2>/dev/null | tr -d '\r' || true)"
last_dst="$(sql "$TARGET_URL" "select coalesce(max(created_at)::text,'') from audit_auditevent" 2>/dev/null | tr -d '\r' || true)"

{
  echo "started_at_utc=$started"
  echo "finished_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "dump_seconds=$((t1 - t0))"
  echo "restore_seconds=$((t2 - t1))"
  echo "dump_bytes=$size"
  echo "tables_compared=${#lines[@]}"
  printf '%s\n' "${lines[@]}"
  echo "last_audit_event_source=$last_src"
  echo "last_audit_event_restored=$last_dst"
  echo "verdict=$verdict"
  echo "note=Le temps de restauration (restore_seconds) est la mesure de départ pour la durée de reprise. Pour la perte de données (RPO) d'une panne réelle, c'est la fenêtre de sauvegarde de l'hébergeur qui compte, pas cet exercice."
} > "$REPORT"
echo "Rapport : $REPORT (verdict $verdict)"
[[ "$verdict" == PASS ]] || exit 1
