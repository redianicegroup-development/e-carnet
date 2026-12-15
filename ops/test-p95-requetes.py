"""Vérifie ops/p95-requetes.py : lecture du format gunicorn, regroupement par route, p95 au rang le plus proche, budget et échantillon trop petit."""
import contextlib
import importlib.util
import io
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("p95_requetes", ROOT / "ops" / "p95-requetes.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

UUID = "7fb32f1c-c437-4806-9c64-45d80d092c04"


def line(path, seconds, status=200, method="GET", prefix="2026-12-14T08:00:00.000000Z "):
    return f"{prefix}{method} {path} {status} {seconds}\n"


def run(lines, *args):
    with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False, encoding="utf-8") as handle:
        handle.writelines(lines)
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = tool.main([handle.name, *args])
    Path(handle.name).unlink()
    return code, out.getvalue(), err.getvalue()


# 1. Rang le plus proche : 100 mesures de 1 à 100 ms -> p95 = 95 ms, p50 = 50 ms (jamais une valeur interpolée).
values = [float(n) for n in range(1, 101)]
assert tool.percentile(values, 0.95) == 95.0 and tool.percentile(values, 0.50) == 50.0
assert tool.percentile([7.0], 0.95) == 7.0
try:
    tool.percentile([], 0.95)
    raise SystemExit("une liste vide doit être refusée")
except ValueError:
    pass

# 2. Les identifiants sont regroupés ; la chaîne de requête et les nombres de fin de chemin aussi.
assert tool.route_of(f"/api/v1/establishments/{UUID}/credentials/") == "/api/v1/establishments/<id>/credentials/"
assert tool.route_of("/api/v1/items/42/") == "/api/v1/items/<id>/"
assert tool.route_of("/api/v1/patient/notifications/pulse/?since=1") == "/api/v1/patient/notifications/pulse/"
assert tool.route_of("/urgence/***") == "/urgence/***"

# 3. Seules les lignes de requête sont lues, avec ou sans horodatage ; le reste est compté comme ignoré.
sample = [line("/api/v1/patient/notifications/pulse/", 0.010), line("/api/v1/patient/notifications/pulse/", "0.020", prefix=""),
          "[2026-12-14 08:00:00 +0000] [7] [INFO] Booting worker with pid: 7\n", "WARNING apps.care.push: push: envoi non planifié\n"]
durations, ignored = tool.parse(sample)
assert ignored == 2 and durations[("GET", "/api/v1/patient/notifications/pulse/")] == [10.0, 20.0]

# 4. Budget tenu : 60 requêtes, p95 de 57 ms.
fast = [line("/api/v1/patient/notifications/pulse/", n / 1000) for n in range(1, 61)]
code, out, err = run(fast, "--route", "pulse", "--budget-ms", "150")
assert code == 0 and "pulse" in out and "p95 ms" in out and err == "", (code, out, err)

# 5. Budget dépassé : le code de sortie le dit et le message nomme la route.
slow = [line("/api/v1/patient/notifications/pulse/", 0.200) for _ in range(60)]
code, out, err = run(slow, "--route", "pulse", "--budget-ms", "150")
assert code == 1 and "HORS BUDGET" in err and "pulse" in err, (code, err)

# 6. Trop peu de mesures : on ne conclut pas.
code, out, err = run(fast[:10], "--route", "pulse", "--budget-ms", "150")
assert code == 1 and "INCONCLUANT" in err and "échantillon trop petit" in out, (code, out, err)

# 7. Aucune requête reconnue : code 2, pas un faux « tout va bien ».
code, out, err = run(["rien d'utile\n"], "--route", "pulse")
assert code == 2 and "Aucune requête reconnue" in err

# 8. Sans budget, le script ne fait qu'afficher (code 0), les routes les plus lentes d'abord.
mixed = fast + [line("/api/v1/slow/", 0.9) for _ in range(60)]
code, out, err = run(mixed)
assert code == 0 and out.index("/api/v1/slow/") < out.index("pulse")

print("p95-requetes : 8 vérifications passées.")
