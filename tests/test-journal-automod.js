"use strict";
// Tests du journal des suppressions : un message supprimé par l'automod n'est journalisé qu'une fois, au casier avec son texte.
// Une suppression ordinaire reste journalisée, et une suppression que Discord refuse ne laisse aucune marque.
// Lancement : node tests/test-journal-automod.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et l'envoi du journal et le casier sont remplacés par des faux.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");

// config.json est généré au démarrage du conteneur : une requête vers config reçoit le faux avant tout chargement.
const CONFIG = path.join(RACINE, "config.json");
const CONFIG_SANS_EXTENSION = path.join(RACINE, "config");
const resolutionOriginale = Module._resolveFilename;
Module._resolveFilename = function (requete, parent, ...reste) {
  if (parent?.filename && path.resolve(path.dirname(parent.filename), requete) === CONFIG_SANS_EXTENSION) return CONFIG;
  return resolutionOriginale.call(this, requete, parent, ...reste);
};
require.cache[CONFIG] = {
  id: CONFIG, filename: CONFIG, loaded: true, exports: { mongourl: "mongodb://test" },
  children: [], paths: [],
};
require("mongoose").connect = async () => {};

// L'envoi du journal et le casier sont remplacés avant de charger l'audit et l'automod, qui reprennent ces fonctions au chargement.
const journal = require(path.join(RACINE, "utils", "journal.js"));
const casier = require(path.join(RACINE, "utils", "casier.js"));
const envois = [];
const entrees = [];
journal.envoyerJournal = async (serveur, embed) => { envois.push(embed); return true; };
casier.enregistrerEntree = async (identite, entree) => { entrees.push(entree); return { warnings: 1 }; };
const audit = require(path.join(RACINE, "utils", "audit.js"));
const automod = require(path.join(RACINE, "automod.js"));

const TERME_INTERDIT = "connard";

function faitMessage({ id, contenu, supprimer = async () => {} }) {
  const auteur = {
    id: "100000000000000002", username: "auteur", tag: "auteur#0001", bot: false,
    displayAvatarURL: () => "https://cdn.example.test/a.png",
  };
  return {
    id,
    guild: { id: "100000000000000001", name: "Serveur test", channels: { cache: new Map() } },
    author: auteur,
    channelId: "100000000000000004",
    channel: { send: async () => ({}) },
    content: contenu,
    attachments: new Map(),
    member: { user: auteur, roles: { cache: { some: () => false } } },
    delete: supprimer,
  };
}

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

test("une suppression ordinaire reste journalisée", async () => {
  envois.length = 0;
  await audit.journaliserSuppression(faitMessage({ id: "10", contenu: "bonjour" }));
  assert.strictEqual(envois.length, 1);
});

test("une suppression marquée par l'automod n'est pas journalisée une seconde fois, et la marque est consommée", async () => {
  envois.length = 0;
  audit.marquerSuppressionAutomod("20");
  const resultat = await audit.journaliserSuppression(faitMessage({ id: "20", contenu: TERME_INTERDIT }));
  assert.strictEqual(resultat, false);
  assert.strictEqual(envois.length, 0);
  await audit.journaliserSuppression(faitMessage({ id: "20", contenu: "bonjour" }));
  assert.strictEqual(envois.length, 1, "la marque doit disparaître après le premier passage");
});

test("l'automod garde le texte fautif au casier et ne le republie pas dans le journal d'audit", async () => {
  envois.length = 0;
  entrees.length = 0;
  // Discord envoie l'événement de suppression pendant l'appel à delete() : le faux le simule.
  let message = null;
  message = faitMessage({
    id: "30",
    contenu: TERME_INTERDIT,
    supprimer: async () => { await audit.journaliserSuppression(message); },
  });
  await automod.filterMessage(message);
  assert.strictEqual(entrees.length, 1, "un avertissement doit être inscrit au casier");
  assert.strictEqual(entrees[0].detail, TERME_INTERDIT, "le texte fautif doit figurer dans le casier");
  assert.strictEqual(envois.length, 0, "la suppression ne doit pas être journalisée une seconde fois");
});

test("si Discord refuse la suppression, aucune marque ne reste : la suppression suivante est journalisée", async () => {
  envois.length = 0;
  await automod.filterMessage(faitMessage({
    id: "40",
    contenu: TERME_INTERDIT,
    supprimer: async () => { throw new Error("Unknown Message"); },
  }));
  await audit.journaliserSuppression(faitMessage({ id: "40", contenu: "texte" }));
  assert.strictEqual(envois.length, 1);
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
