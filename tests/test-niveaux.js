"use strict";
// Calculs de niveau, prestige et XP totale (utils/niveaux.js) : seuils entiers, correspondance avec la définition de référence,
// aller-retour entre XP totale et état, et indépendance vis-à-vis de careerXP (absent ou en retard sur les anciens documents).
// Lancement : node tests/test-niveaux.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const { LMAX, blocPrestige, niveauDepuisXp, etatDepuisCarriere, carriereDerivee } = require(path.join(__dirname, "..", "utils", "niveaux.js"));

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Générateur pseudo-aléatoire déterministe : les tests restent reproductibles.
function aleatoire(graine) {
  let etat = graine >>> 0;
  return () => {
    etat = (etat + 0x6d2b79f5) >>> 0;
    let t = etat;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Référence lente : plus grand L tel que L² × (100 + 15 p) ≤ xp, au moins 1 à partir du prestige 1.
function niveauDeReference(xp, p) {
  const echelle = 100 + 15 * p;
  let niveau = 0;
  while ((niveau + 1) * (niveau + 1) * echelle <= xp) niveau += 1;
  return p > 0 ? Math.max(1, niveau) : niveau;
}

test("seuils des prestiges : 51² × (100 + 15 p), en nombres entiers", () => {
  assert.strictEqual(blocPrestige(0), 260100);
  assert.strictEqual(blocPrestige(1), 299115);
  assert.strictEqual(blocPrestige(2), 338130);
  for (let p = 0; p < 12; p += 1) assert.ok(Number.isInteger(blocPrestige(p)), `prestige ${p}`);
});

test("niveau depuis l'XP au prestige 0 : seuils exacts (L² × 100)", () => {
  assert.strictEqual(niveauDepuisXp(0, 0), 0);
  assert.strictEqual(niveauDepuisXp(99, 0), 0);
  assert.strictEqual(niveauDepuisXp(100, 0), 1);
  assert.strictEqual(niveauDepuisXp(399, 0), 1);
  assert.strictEqual(niveauDepuisXp(400, 0), 2);
  assert.strictEqual(niveauDepuisXp(249999, 0), 49);
  assert.strictEqual(niveauDepuisXp(250000, 0), 50);
  assert.strictEqual(niveauDepuisXp(259999, 0), 50);
});

test("à partir du prestige 1 le niveau est au moins 1 (un prestige ne se garde pas au niveau 0)", () => {
  assert.strictEqual(niveauDepuisXp(0, 1), 1);
  assert.strictEqual(niveauDepuisXp(114, 1), 1);
  assert.strictEqual(niveauDepuisXp(115, 1), 1);
  assert.strictEqual(niveauDepuisXp(460, 1), 2);
});

test("niveau depuis l'XP : identique à la définition de référence sur 20 000 tirages (prestiges 0 à 5)", () => {
  const hasard = aleatoire(42);
  for (let i = 0; i < 20000; i += 1) {
    const p = Math.floor(hasard() * 6);
    const xp = Math.floor(hasard() * blocPrestige(p));
    assert.strictEqual(niveauDepuisXp(xp, p), niveauDeReference(xp, p), `xp ${xp}, prestige ${p}`);
  }
});

test("XP au-delà du bloc : le niveau 51 signale le passage au prestige suivant", () => {
  assert.ok(niveauDepuisXp(blocPrestige(0), 0) >= LMAX + 1);
});

test("état depuis l'XP totale : valeurs exactes aux limites des prestiges", () => {
  assert.deepStrictEqual(etatDepuisCarriere(0), { prestige: 0, level: 0, xp: 0 });
  assert.deepStrictEqual(etatDepuisCarriere(259999), { prestige: 0, level: 50, xp: 259999 });
  assert.deepStrictEqual(etatDepuisCarriere(260100), { prestige: 1, level: 1, xp: 0 });
  assert.deepStrictEqual(etatDepuisCarriere(260100 + 299114), { prestige: 1, level: 50, xp: 299114 });
  assert.deepStrictEqual(etatDepuisCarriere(260100 + 299115), { prestige: 2, level: 1, xp: 0 });
});

test("aller-retour : l'état rebâti depuis une XP totale redonne cette XP totale (5 000 tirages)", () => {
  const hasard = aleatoire(7);
  for (let i = 0; i < 5000; i += 1) {
    const carriere = Math.floor(hasard() * 3000000);
    const etat = etatDepuisCarriere(carriere);
    assert.strictEqual(carriereDerivee({ prestige: etat.prestige, xp: etat.xp }), carriere, `carrière ${carriere}`);
    assert.ok(etat.level >= (etat.prestige > 0 ? 1 : 0) && etat.level <= LMAX, `niveau ${etat.level} pour ${carriere}`);
  }
});

test("XP totale : XP du prestige en cours plus les blocs des prestiges passés, sans lire careerXP", () => {
  assert.strictEqual(carriereDerivee({ prestige: 0, xp: 1200, careerXP: 0 }), 1200);
  assert.strictEqual(carriereDerivee({ prestige: 1, xp: 50, careerXP: 12300 }), 260150);
  assert.strictEqual(carriereDerivee({ prestige: 2, xp: 0 }), 260100 + 299115);
  assert.strictEqual(carriereDerivee({ xp: 500 }), 500, "un document sans prestige est au prestige 0");
  assert.strictEqual(carriereDerivee({ prestige: 0, careerXP: 999 }), 0, "sans XP, le champ careerXP ne compte pas");
});

test("un gain qui franchit le seuil du prestige ne perd aucune XP", () => {
  const avant = { prestige: 0, xp: blocPrestige(0) - 1 };
  assert.deepStrictEqual(etatDepuisCarriere(carriereDerivee(avant) + 1), { prestige: 1, level: 1, xp: 0 });
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      console.log(`✔ ${nom}`);
    } catch (erreur) {
      echecs += 1;
      console.log(`✘ ${nom}\n   ${erreur.message}`);
    }
  }
  console.log(echecs ? `\n${echecs} échec(s) sur ${tests.length}.` : `\nTous les tests passent (${tests.length}).`);
  if (echecs) process.exitCode = 1;
}

executerTests();
