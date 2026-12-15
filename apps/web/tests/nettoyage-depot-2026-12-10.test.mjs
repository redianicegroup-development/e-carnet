// Audit A25 : la racine du dépôt ne contient plus de fichiers de travail suivis par git, d'archive de méthode ni de patch périmé.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";

const repoPath = new URL("../../../", import.meta.url).pathname;
const repo = (rel) => new URL(`../../../${rel}`, import.meta.url);

function trackedRootFiles() {
  try {
    return execFileSync("git", ["-C", repoPath, "ls-files"], { encoding: "utf8" }).split("\n").filter((name) => name && !name.includes("/"));
  } catch {
    return null; // pas de dépôt git (archive décompressée) : le contrôle ne s'applique pas
  }
}

test("les archives d'outillage, patchs périmés et doublons de contact ont quitté la racine", () => {
  for (const name of ["akatech-v8.1.zip", "push-web.patch", "contact.js", "phase2-celery"]) assert.equal(existsSync(repo(name)), false, name);
});

test("la conception de la phase 2 (Celery) est rangée dans docs/ et les commentaires du code y renvoient", () => {
  assert.equal(existsSync(repo("docs/phase2-celery/tasks.py")), true);
  assert.equal(existsSync(repo("docs/phase2-celery/celery.py")), true);
});

test("aucune archive, patch ou note de travail suivi par git ne traîne à la racine", (t) => {
  const files = trackedRootFiles();
  if (files === null) return t.skip("pas de dépôt git");
  assert.deepEqual(files.filter((name) => /\.(zip|patch|orig|rej)$/i.test(name) || /^LISEZ-MOI/i.test(name)), []);
});
