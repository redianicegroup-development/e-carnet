// Visite guidée et « Comment ça marche ? » suivent les pilotes de lancement 1, 2 et 3 : une étape ou une phrase qui parle d'une fonction
// fermée par le pilote en cours disparaît, et rien ne change quand tout est ouvert (pilote 3, ou API pas encore à jour).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const tour = await import("../src/lib/tour.ts");
const howto = await import("../src/lib/howto.ts");
const pilotLib = await import("../src/lib/pilot.ts");

/* Le catalogue du serveur fait foi : on le relit plutôt que de recopier les niveaux (une fonction qui change de pilote change aussi ces tests). */
const CATALOGUE = [...read("../api/apps/identity/pilot.py").matchAll(/Feature\("(\w+)", (\d),/g)].map((match) => ({ key: match[1], level: Number(match[2]) }));
const pilotAt = (level) => ({ level, features: CATALOGUE.filter((feature) => feature.level <= level).map((feature) => feature.key) });
const closedAt = (level) => CATALOGUE.filter((feature) => feature.level > level).map((feature) => feature.key);
const SPACES = ["patient", "professional", "establishment", "laboratory"];

const texts = (steps) => steps.map((step) => `${step.title} ${step.text}`).join("\n");
const tourText = (space, level) => texts(tour.tourSteps(space, pilotAt(level)));
const howtoText = (space, level) => texts(howto.howToSteps(space, { clinical: true, pilot: pilotAt(level) }));
const howtoIds = (space, level) => howto.howToSteps(space, { clinical: true, pilot: pilotAt(level) }).map((step) => step.id);

test("le catalogue relu du serveur est complet : 20 fonctions, trois niveaux, les bannières au pilote 1", () => {
  assert.equal(CATALOGUE.length, 20);
  assert.deepEqual([...new Set(CATALOGUE.map((feature) => feature.level))].sort(), [1, 2, 3]);
  assert.equal(CATALOGUE.find((feature) => feature.key === "ads").level, 1);
});

test("tout ouvert : pilote 3 ou sans information de pilote, les guides gardent leurs textes d'origine", () => {
  for (const space of SPACES) {
    assert.deepEqual(tour.tourSteps(space, pilotAt(3)), tour.tourSteps(space), `visite ${space}`);
    assert.deepEqual(tour.tourSteps(space, null), tour.tourSteps(space), `visite ${space} (null)`);
    assert.deepEqual(howto.howToSteps(space, { clinical: true, pilot: pilotAt(3) }), howto.howToSteps(space, { clinical: true }), `guide ${space}`);
  }
  const patient = tourText("patient", 3);
  assert.match(patient, /traitements, vaccins et documents/);
  assert.match(patient, /Vos consultations, vos vaccins, vos mesures, et surtout qui a eu accès/);
  assert.match(patient, /Visites, accès, vaccins et traitements : les alertes/);
  assert.match(tourText("professional", 3), /Enregistrez vos consultations, rédigez des ordonnances \(avec votre cachet et votre signature\) et planifiez le suivi/);
  assert.deepEqual(howtoIds("patient", 3), ["prepare", "share", "history", "child", "trusted", "account"]);
  assert.match(howtoText("professional", 3), /attendez le résultat du laboratoire avant de signer/);
  assert.match(howtoText("establishment", 3), /responsable de votre laboratoire/);
  assert.match(howtoText("establishment", 3), /Voir les dossiers, avec un motif/);
});

test("pilote 1 : la consultation seule, sans vaccins, enfants, proches, laboratoire ni planification", () => {
  const patientTour = tourText("patient", 1);
  assert.match(patientTour, /Allergies, antécédents, traitements et documents/);
  assert.match(patientTour, /Vos consultations et surtout qui a eu accès à vos données/);
  assert.match(patientTour, /Visites et accès : les alertes/);
  assert.doesNotMatch(patientTour, /vaccin|vos mesures/i);
  assert.deepEqual(howtoIds("patient", 1), ["prepare", "share", "history", "account"], "ni « Carnet enfant » ni « Proches de confiance »");
  assert.doesNotMatch(howtoText("patient", 1), /enfant|proche/i);
  assert.doesNotMatch(tourText("professional", 1), /planifiez/);
  assert.match(tourText("professional", 1), /Enregistrez vos consultations et rédigez des ordonnances \(avec votre cachet et votre signature\)\./);
  assert.doesNotMatch(howtoText("professional", 1), /laboratoire/i);
  assert.match(howtoText("professional", 1), /la signature clôt la consultation et ferme l’accès\./);
  assert.doesNotMatch(howtoText("establishment", 1), /laboratoire/i);
});

test("pilote 2 : ajoute vaccins, enfants, proches et rendez-vous, mais pas encore le laboratoire ni l'ouverture de dossier", () => {
  assert.match(tourText("patient", 2), /traitements, vaccins et documents/);
  assert.match(tourText("patient", 2), /Vos consultations, vos vaccins, vos mesures, et surtout/);
  assert.match(tourText("patient", 2), /Visites, accès, vaccins et traitements/);
  assert.deepEqual(howtoIds("patient", 2), ["prepare", "share", "history", "child", "trusted", "account"]);
  assert.match(howtoText("patient", 2), /carnet enfant/i);
  assert.match(howtoText("patient", 2), /pour un enfant mineur, utilisez « Carnet enfant »\./);
  assert.match(tourText("professional", 2), /et planifiez le suivi de vos patients/, "les rendez-vous ouvrent la planification");
  assert.doesNotMatch(howtoText("professional", 2), /laboratoire/i);
  assert.doesNotMatch(howtoText("establishment", 2), /laboratoire/i);
});

test("un proche de confiance sans carnet enfant ne renvoie pas à « Carnet enfant »", () => {
  const pilot = { level: 2, features: ["trusted_contacts"] };
  const steps = howto.howToSteps("patient", { clinical: true, pilot });
  assert.deepEqual(steps.map((step) => step.id), ["prepare", "share", "history", "trusted", "account"]);
  const trusted = steps.find((step) => step.id === "trusted");
  assert.match(trusted.text, /Ce n’est pas une représentation légale\.$/);
});

test("établissement : « Dossiers » parle de l'ouverture avec motif seulement au pilote 3", () => {
  const records = (level) => howto.howToSteps("establishment", { clinical: true, pilot: pilotAt(level) }).find((step) => step.id === "records");
  for (const level of [1, 2]) {
    assert.equal(records(level).title, "Retrouver vos patients", `pilote ${level}`);
    assert.doesNotMatch(records(level).text, /motif|clôturez|notifié/i, `pilote ${level} : la fiche seule, sans ouverture de dossier`);
    assert.equal(records(level).target, "nav-dossiers", "l'onglet existe à tous les niveaux");
  }
  assert.equal(records(3).title, "Voir les dossiers, avec un motif");
  assert.match(records(3).text, /motif d’ouverture/);
});

test("laboratoire : pas de visite ni de guide tant que le pilote ne l'ouvre pas (ni si son interrupteur est éteint)", () => {
  for (const level of [1, 2]) {
    assert.deepEqual(tour.tourSteps("laboratory", pilotAt(level)), [], `visite, pilote ${level}`);
    assert.deepEqual(howto.howToSteps("laboratory", { clinical: true, pilot: pilotAt(level) }), [], `guide, pilote ${level}`);
  }
  assert.ok(tour.tourSteps("laboratory", pilotAt(3)).length >= 4);
  assert.ok(howto.howToSteps("laboratory", { clinical: true, pilot: pilotAt(3) }).length >= 3);
  const switchedOff = { level: 3, features: pilotAt(3).features.filter((key) => key !== "laboratory") };
  assert.deepEqual(tour.tourSteps("laboratory", switchedOff), []);
  assert.deepEqual(howto.howToSteps("laboratory", { clinical: true, pilot: switchedOff }), []);
});

test("aucune fonction fermée n'est nommée, à aucun niveau, dans aucun espace", () => {
  const WORDS = {
    vaccinations: /vaccin/i,
    children: /enfant/i,
    trusted_contacts: /proches? de confiance/i,
    laboratory: /laborato/i,
    record_opening: /motif d’ouverture/i,
    measurements: /mesures/i,
    referrals: /adressage/i,
    billing: /factur/i,
    appointments: /rendez-vous|agenda/i,
  };
  for (const level of [1, 2, 3]) {
    for (const key of closedAt(level)) {
      const word = WORDS[key];
      if (!word) continue;
      for (const space of SPACES) {
        assert.doesNotMatch(tourText(space, level), word, `visite ${space}, pilote ${level} : « ${key} » est fermé`);
        assert.doesNotMatch(howtoText(space, level), word, `guide ${space}, pilote ${level} : « ${key} » est fermé`);
      }
    }
  }
});

test("les étapes gardent leurs repères : une étape retirée ne laisse ni trou ni texte vide", () => {
  for (const level of [1, 2, 3]) {
    for (const space of SPACES) {
      const steps = tour.tourSteps(space, pilotAt(level));
      const guide = howto.howToSteps(space, { clinical: true, pilot: pilotAt(level) });
      for (const step of [...steps, ...guide]) {
        assert.ok(step.title.length > 2 && step.text.length > 20, `${space} ${step.id}, pilote ${level}`);
        assert.doesNotMatch(`${step.title} ${step.text}`, /undefined|false|\[object|  | ,|,,|\.\./, `${space} ${step.id}, pilote ${level} : texte mal recomposé`);
        assert.equal("feature" in step, false, "la fonction de pilote ne sort pas de la bibliothèque");
      }
      if (steps.length > 0) assert.equal(steps[steps.length - 1].id, "account", "le menu du compte reste en dernier");
      if (guide.length > 0) assert.equal(guide[guide.length - 1].id, "account");
    }
  }
});

test("un médecin sans rattachement garde l'étape verrouillée, au pilote 1 comme au 3", () => {
  for (const level of [1, 3]) {
    const steps = howto.howToSteps("professional", { clinical: false, pilot: pilotAt(level) });
    const scan = steps.find((step) => step.id === "scan");
    assert.equal(scan.href, undefined);
    assert.equal(scan.target, undefined);
    assert.match(scan.text, /dès que votre rattachement est confirmé/);
  }
});

test("frenchList et pilotOpener : énumération française, tout ouvert sans information de pilote", () => {
  assert.equal(pilotLib.frenchList(["a", false, "b", null, "c"]), "a, b et c");
  assert.equal(pilotLib.frenchList(["a", undefined, "b"]), "a et b");
  assert.equal(pilotLib.frenchList([false, "seul"]), "seul");
  assert.equal(pilotLib.frenchList([false, null]), "");
  assert.equal(pilotLib.pilotOpener(undefined)("billing"), true);
  assert.equal(pilotLib.pilotOpener(pilotAt(1))("billing"), false);
  assert.equal(pilotLib.pilotOpener(pilotAt(1))("ads"), true, "les bannières sont du pilote 1");
  assert.equal(pilotLib.gateIsOpen(["children", "billing"], pilotLib.pilotOpener(pilotAt(2))), false, "toutes les fonctions citées doivent être ouvertes");
});

test("le shell passe le pilote aux deux guides et ne les lance pas sur une page que le pilote ferme", () => {
  const shell = read("src/components/shell/SpaceShell.tsx");
  assert.match(shell, /!profilePending && !pilotLock && <ProductTour space=\{space\} accountId=\{state\.account\.id\} pilot=\{state\.account\.pilot\} \/>/);
  assert.match(shell, /!profilePending && !pilotLock && <HowToTour [^>]*pilot=\{state\.account\.pilot\} \/>/);
  const product = read("src/components/tour/ProductTour.tsx");
  assert.match(product, /tourSteps\(space, pilotRef\.current\)/);
  const guide = read("src/components/tour/HowToTour.tsx");
  assert.match(guide, /howToSteps\(space, \{ clinical: clinical === true, pilot: pilotRef\.current \}\)/);
  // Le niveau est lu au moment de commencer : changer de niveau ne relance pas la visite et ne coupe pas celle qui est en cours.
  assert.match(product, /useEffect\(\(\) => \{ pilotRef\.current = pilot; \}, \[pilot\]\)/);
  assert.match(guide, /useEffect\(\(\) => \{ pilotRef\.current = pilot; \}, \[pilot\]\)/);
});
