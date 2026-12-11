"use strict";
// Tests des règles de sanction : durées, menu, contrôle de la cible et mise en forme du casier. Aucun réseau ni base.
// Lancement : node tests/test-moderation.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const { PermissionFlagsBits } = require("discord.js");

const RACINE = path.join(__dirname, "..");
const sanctions = require(path.join(RACINE, "utils", "sanctions.js"));

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

const TYPES = ["avertissement", "timeout", "expulsion", "bannissement"];

test("chaque sanction a un type connu, un libellé et un droit Discord existant", () => {
  for (const [cle, sanction] of Object.entries(sanctions.SANCTIONS)) {
    assert.ok(TYPES.includes(sanction.type), `${cle} : type inconnu`);
    assert.ok(sanction.libelle.length > 0, `${cle} : libellé vide`);
    assert.ok(sanction.permission in PermissionFlagsBits, `${cle} : droit inconnu`);
  }
});

test("un timeout dure au moins une minute et reste dans la limite de Discord (28 jours)", () => {
  for (const [cle, sanction] of Object.entries(sanctions.SANCTIONS)) {
    if (sanction.type !== "timeout") continue;
    assert.ok(sanction.minutes >= 1 && sanction.minutes <= sanctions.DUREE_MAX_TIMEOUT_MINUTES, cle);
  }
});

test("le menu reste sous 25 choix, avec des valeurs uniques et des textes dans les limites", () => {
  const choix = sanctions.choixSanctions();
  assert.ok(choix.length <= 25);
  assert.strictEqual(new Set(choix.map((c) => c.value)).size, choix.length);
  for (const c of choix) {
    assert.ok(c.label.length <= 100, c.value);
    assert.ok(c.description.length > 0 && c.description.length <= 100, c.value);
  }
});

test("formaterDuree : minutes, heures et jours, au singulier comme au pluriel", () => {
  const attendu = [[1, "1 minute"], [10, "10 minutes"], [60, "1 heure"], [90, "90 minutes"], [120, "2 heures"], [1440, "1 jour"], [2880, "2 jours"], [10080, "7 jours"]];
  for (const [minutes, texte] of attendu) {
    assert.strictEqual(sanctions.formaterDuree(minutes), texte, `${minutes} minutes`);
  }
});

test("les libellés des timeouts reprennent la durée formatée", () => {
  assert.strictEqual(sanctions.SANCTIONS.timeout60.libelle, "Timeout de 1 heure");
  assert.strictEqual(sanctions.SANCTIONS.timeout10080.libelle, "Timeout de 7 jours");
});

// Une cible normale, sous le modérateur, que le bot peut sanctionner.
const auteur = { id: "mod", positionRole: 10 };
const bot = { id: "bot" };
const cibleOk = { id: "cible", positionRole: 5, moderable: true, expulsable: true, bannable: true };
function verifier(surcharges = {}) {
  return sanctions.verifierCible({
    auteur,
    cible: cibleOk,
    bot,
    proprietaireId: "proprietaire",
    sanction: sanctions.SANCTIONS.timeout60,
    ...surcharges,
  });
}

test("verifierCible : membre absent ou déjà parti", () => {
  assert.match(verifier({ cible: null }), /introuvable/);
});

test("verifierCible : on ne se sanctionne pas soi-même, ni le bot, ni le propriétaire", () => {
  assert.match(verifier({ cible: { ...cibleOk, id: "mod" } }), /toi-même/);
  assert.match(verifier({ cible: { ...cibleOk, id: "bot" } }), /moi-même/);
  assert.match(verifier({ cible: { ...cibleOk, id: "proprietaire" } }), /propriétaire/);
});

test("verifierCible : un rôle égal ou supérieur bloque, sauf pour le propriétaire", () => {
  assert.match(verifier({ cible: { ...cibleOk, positionRole: 10 } }), /rôle égal ou supérieur/);
  assert.match(verifier({ cible: { ...cibleOk, positionRole: 12 } }), /rôle égal ou supérieur/);
  assert.strictEqual(verifier({ auteur: { id: "proprietaire", positionRole: 1 }, cible: { ...cibleOk, positionRole: 50 } }), null);
});

test("verifierCible : le bot doit pouvoir appliquer la sanction choisie", () => {
  assert.match(verifier({ cible: { ...cibleOk, moderable: false } }), /timeout/);
  assert.match(verifier({ sanction: sanctions.SANCTIONS.expulsion, cible: { ...cibleOk, expulsable: false } }), /expulser/);
  assert.match(verifier({ sanction: sanctions.SANCTIONS.bannissement, cible: { ...cibleOk, bannable: false } }), /bannir/);
});

test("verifierCible : une sanction permise renvoie null", () => {
  assert.strictEqual(verifier(), null);
  assert.strictEqual(verifier({ sanction: sanctions.SANCTIONS.avertissement, cible: { ...cibleOk, moderable: false } }), null);
});

const maintenant = new Date("2026-12-11T12:00:00Z");
function entree(raison, indice = 0) {
  return { type: "avertissement", detail: "", raison, auteurNom: "modo", date: new Date(maintenant.getTime() + indice * 60000) };
}

test("formaterHistorique : sans entrée, un message le dit", () => {
  assert.strictEqual(sanctions.formaterHistorique([]), "Aucune sanction enregistrée.");
});

test("ligneHistorique : type en gras, précisions, auteur et date au format Discord", () => {
  const ligne = sanctions.ligneHistorique({ type: "timeout", detail: "1 heure", raison: "Spam", auteurNom: "modo", date: maintenant });
  assert.strictEqual(ligne, `<t:${Math.floor(maintenant.getTime() / 1000)}:d> **Timeout** : 1 heure · Spam (par modo)`);
});

test("formaterHistorique : dix entrées au plus, les plus récentes d'abord", () => {
  const entrees = Array.from({ length: 12 }, (_, i) => entree(`raison ${i}`, i));
  const lignes = sanctions.formaterHistorique(entrees).split("\n");
  assert.strictEqual(lignes.length, 10);
  assert.match(lignes[0], /raison 11/);
  assert.match(lignes[9], /raison 2\b/);
});

test("formaterHistorique : reste sous la taille d'un champ d'embed, même avec des raisons longues", () => {
  const entrees = Array.from({ length: 10 }, (_, i) => entree("x".repeat(300), i));
  assert.ok(sanctions.formaterHistorique(entrees).length <= 1024);
});

test("resumeCasier : sans casier, zéro avertissement, pas de mute", () => {
  assert.deepStrictEqual(sanctions.resumeCasier(null, maintenant), {
    avertissements: 0,
    mute: "Aucun",
    historique: "Aucune sanction enregistrée.",
  });
});

test("resumeCasier : un mute en cours montre sa fin, un mute passé n'est plus affiché", () => {
  const finMute = new Date(maintenant.getTime() + 86400000);
  const actif = sanctions.resumeCasier({ warnings: 2, muteEnd: finMute, historique: [] }, maintenant);
  assert.strictEqual(actif.avertissements, 2);
  assert.strictEqual(actif.mute, `Jusqu'au <t:${Math.floor(finMute.getTime() / 1000)}:f>`);
  const passe = sanctions.resumeCasier({ warnings: 0, muteEnd: new Date(maintenant.getTime() - 1000), historique: [] }, maintenant);
  assert.strictEqual(passe.mute, "Aucun");
});

test("libelleType : les types connus ont leur libellé, un type inconnu reste tel quel", () => {
  assert.strictEqual(sanctions.libelleType("retrait"), "Retrait");
  assert.strictEqual(sanctions.libelleType("automod"), "Automod");
  assert.strictEqual(sanctions.libelleType("autre"), "autre");
});

// Sans ce chemin dans le schéma, Mongoose écarte l'historique à l'écriture : ce test garde la déclaration.
test("models/warns : le schéma déclare l'historique, une entrée garde son type et sa raison", () => {
  const Warning = require(path.join(RACINE, "models", "warns.js"));
  assert.ok(Warning.schema.path("historique"), "chemin historique absent du schéma");
  const casier = new Warning({ userId: "1", guildId: "2", userName: "u", guildName: "g", historique: [{ type: "retrait", raison: "x" }] });
  assert.strictEqual(casier.historique[0].type, "retrait");
  assert.strictEqual(casier.historique[0].raison, "x");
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
