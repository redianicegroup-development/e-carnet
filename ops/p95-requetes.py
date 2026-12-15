#!/usr/bin/env python3
"""Calcule le p95 des temps de réponse de l'API à partir d'un export de journaux Render (audit A04, lot 7 point 17).

Le démarrage de l'API journalise chaque requête ainsi (gunicorn, `--access-logformat '%(m)s %(U)s %(s)s %(L)s'`) :
    GET /api/v1/patient/notifications/pulse/ 200 0.012345
soit méthode, chemin, code de réponse et durée en secondes. Les jetons des chemins publics sont déjà masqués par `config/log_masking.py`.
Le script lit un ou plusieurs fichiers (ou l'entrée standard), ignore tout ce qui n'a pas cette forme (horodatage de Render en tête de ligne
compris) et regroupe par route : les identifiants (UUID, nombres) sont remplacés par <id>.

Usage :
    python ops/p95-requetes.py export-render.log
    python ops/p95-requetes.py export-render.log --route pulse --budget-ms 150      # code de sortie 1 si le p95 dépasse 150 ms
    cat export-render.log | python ops/p95-requetes.py --route pulse

Le p95 est calculé au rang le plus proche (le plus petit temps qui couvre au moins 95 % des requêtes) : sans interpolation, donc toujours un
temps réellement observé. En dessous de 50 requêtes par route, l'échantillon est signalé comme trop petit pour conclure.
"""
import argparse
import math
import re
import sys
from collections import defaultdict

LINE = re.compile(r"(?P<method>GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (?P<path>/\S*) (?P<status>\d{3}) (?P<seconds>\d+(?:\.\d+)?)\s*$")
UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
NUMBER = re.compile(r"(?<=/)\d+(?=/|$)")
MIN_SAMPLE = 50


def route_of(path):
    path = path.split("?", 1)[0]
    return NUMBER.sub("<id>", UUID.sub("<id>", path))


def percentile(sorted_values, fraction):
    """Rang le plus proche : la plus petite valeur couvrant au moins `fraction` des mesures."""
    if not sorted_values:
        raise ValueError("aucune mesure")
    rank = max(1, math.ceil(fraction * len(sorted_values)))
    return sorted_values[rank - 1]


def parse(lines):
    """Rend {(méthode, route): [durées en ms]} et le nombre de lignes lues sans pouvoir les interpréter."""
    durations, ignored = defaultdict(list), 0
    for raw in lines:
        match = LINE.search(raw.rstrip("\n"))
        if not match:
            ignored += 1
            continue
        durations[(match["method"], route_of(match["path"]))].append(float(match["seconds"]) * 1000)
    return durations, ignored


def summarize(durations, route_filter=""):
    rows = []
    for (method, route), values in durations.items():
        if route_filter and route_filter not in route:
            continue
        values = sorted(values)
        rows.append({"method": method, "route": route, "n": len(values), "p50": percentile(values, 0.50), "p95": percentile(values, 0.95), "max": values[-1]})
    return sorted(rows, key=lambda row: (-row["p95"], row["route"]))


def main(argv=None):
    parser = argparse.ArgumentParser(description="p95 des temps de réponse par route, depuis un export de journaux Render.")
    parser.add_argument("files", nargs="*", help="fichiers de journaux (entrée standard si absent)")
    parser.add_argument("--route", default="", help="ne garder que les routes contenant ce texte (ex. pulse)")
    parser.add_argument("--budget-ms", type=float, default=None, help="sort avec le code 1 si un p95 dépasse ce budget, ou si l'échantillon est trop petit")
    parser.add_argument("--top", type=int, default=15, help="nombre de routes affichées (les plus lentes d'abord)")
    args = parser.parse_args(argv)

    lines = []
    for name in args.files:
        with open(name, encoding="utf-8", errors="replace") as handle:
            lines.extend(handle)
    if not args.files:
        lines = sys.stdin.read().splitlines()
    durations, ignored = parse(lines)
    rows = summarize(durations, args.route)
    if not rows:
        print("Aucune requête reconnue" + (f" pour la route « {args.route} »" if args.route else "") + f" ({ignored} lignes ignorées).", file=sys.stderr)
        return 2

    print(f"{'méthode':8} {'route':64} {'n':>7} {'p50 ms':>8} {'p95 ms':>8} {'max ms':>8}")
    for row in rows[: args.top]:
        flag = "  ← échantillon trop petit" if row["n"] < MIN_SAMPLE else ""
        print(f"{row['method']:8} {row['route'][:64]:64} {row['n']:>7} {row['p50']:>8.1f} {row['p95']:>8.1f} {row['max']:>8.1f}{flag}")
    print(f"\n{sum(row['n'] for row in rows)} requêtes retenues, {ignored} lignes ignorées (autre chose qu'une requête).")

    if args.budget_ms is None:
        return 0
    too_slow = [row for row in rows if row["p95"] > args.budget_ms]
    too_small = [row for row in rows if row["n"] < MIN_SAMPLE]
    for row in too_slow:
        print(f"HORS BUDGET : {row['method']} {row['route']} p95 = {row['p95']:.1f} ms > {args.budget_ms:g} ms", file=sys.stderr)
    for row in too_small:
        print(f"INCONCLUANT : {row['method']} {row['route']} n = {row['n']} < {MIN_SAMPLE}", file=sys.stderr)
    return 1 if too_slow or too_small else 0


if __name__ == "__main__":
    sys.exit(main())
