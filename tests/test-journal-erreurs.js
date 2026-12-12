"use strict";
// Journalisation des erreurs « .catch » : les erreurs Discord attendues (message, salon, interaction ou membre
// disparu) ne sont pas journalisées ; les autres le sont, avec le contexte donné par l'appelant.
// Lancement : node tests/test-journal-erreurs.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const { journaliserErreur, CODES_DISCORD_BENINS } = require(path.join(__dirname, "..", "utils", "erreurs"));

// Les appels à console.error sont notés au lieu d'être affichés : les tests vérifient ce qui serait journalisé.
const journal = [];
const erreurOriginale = console.error;
console.error = (...args) => journal.push(args);

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

function erreurDiscord(code, message = "Erreur Discord") {
  return Object.assign(new Error(message), { code });
}

test("erreurs Discord attendues : rien n'est journalisé, et le flux continue", async () => {
  for (const code of [10003, 10007, 10008, 10062]) {
    journal.length = 0;
    const resultat = await Promise.reject(erreurDiscord(code)).catch(journaliserErreur("test"));
    assert.strictEqual(resultat, undefined, `le code ${code} doit être avalé sans relancer l'erreur`);
    assert.strictEqual(journal.length, 0, `le code ${code} ne doit pas être journalisé`);
  }
});

test("liste des codes bénins : exactement les quatre codes attendus", () => {
  assert.deepStrictEqual([...CODES_DISCORD_BENINS].sort((a, b) => a - b), [10003, 10007, 10008, 10062]);
});

test("autre erreur Discord (permissions manquantes) : journalisée avec son contexte", async () => {
  journal.length = 0;
  await Promise.reject(erreurDiscord(50013, "Missing Permissions")).catch(journaliserErreur("automod : permissions"));
  assert.strictEqual(journal.length, 1);
  assert.strictEqual(journal[0][0], "[automod : permissions]");
  // La trace (stack) est journalisée : elle contient le message de l'erreur.
  assert.ok(String(journal[0][1]).includes("Missing Permissions"));
});

test("erreur sans code : journalisée", async () => {
  journal.length = 0;
  await Promise.reject(new TypeError("membre absent")).catch(journaliserErreur("test"));
  assert.strictEqual(journal.length, 1);
});

test("rejet avec une valeur qui n'est pas une erreur : journalisée telle quelle", async () => {
  journal.length = 0;
  await Promise.reject("texte brut").catch(journaliserErreur("test"));
  assert.strictEqual(journal.length, 1);
  assert.strictEqual(journal[0][1], "texte brut");
});

test("appel sans erreur (undefined) : journalisé sans exception", () => {
  journal.length = 0;
  journaliserErreur("test")(undefined);
  assert.strictEqual(journal.length, 1);
});

(async () => {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      erreurOriginale(`  ✔ ${nom}`);
    } catch (erreur) {
      echecs++;
      erreurOriginale(`  ✘ ${nom}\n      ${erreur.message}`);
    }
  }
  console.error = erreurOriginale;
  if (echecs > 0) {
    console.log(`${echecs} test(s) en échec sur ${tests.length}.`);
    process.exitCode = 1;
  } else {
    console.log(`Tous les tests de la journalisation des erreurs passent (${tests.length}).`);
  }
})();
