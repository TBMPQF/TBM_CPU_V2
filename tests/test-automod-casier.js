"use strict";
// Tests de l'automod : un message qui contient un terme interdit est supprimé, et l'avertissement part au casier avec le
// texte fautif. Un message sans terme interdit n'est ni supprimé ni inscrit. Une suppression refusée par Discord laisse
// l'avertissement en place.
// Lancement : node tests/test-automod-casier.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et le casier et l'envoi du journal sont remplacés par des faux.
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

// L'envoi du journal et le casier sont remplacés avant de charger l'automod, qui reprend ces fonctions au chargement.
const journal = require(path.join(RACINE, "utils", "journal.js"));
const casier = require(path.join(RACINE, "utils", "casier.js"));
const envois = [];
const entrees = [];
journal.envoyerJournal = async (serveur, embed) => { envois.push(embed); return true; };
casier.enregistrerEntree = async (identite, entree) => { entrees.push(entree); return { warnings: 1 }; };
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

test("un terme interdit : le message est supprimé et l'avertissement part au casier avec le texte fautif", async () => {
  entrees.length = 0;
  let supprime = false;
  await automod.filterMessage(faitMessage({
    id: "30",
    contenu: TERME_INTERDIT,
    supprimer: async () => { supprime = true; },
  }));
  assert.strictEqual(supprime, true, "le message doit être supprimé");
  assert.strictEqual(entrees.length, 1, "un avertissement doit être inscrit au casier");
  assert.strictEqual(entrees[0].detail, TERME_INTERDIT, "le texte fautif doit figurer dans le casier");
});

test("si Discord refuse la suppression, l'avertissement est tout de même inscrit au casier", async () => {
  entrees.length = 0;
  await automod.filterMessage(faitMessage({
    id: "40",
    contenu: TERME_INTERDIT,
    supprimer: async () => { throw new Error("Unknown Message"); },
  }));
  assert.strictEqual(entrees.length, 1);
});

test("un message sans terme interdit n'est ni supprimé ni inscrit au casier", async () => {
  entrees.length = 0;
  let supprime = false;
  const resultat = await automod.filterMessage(faitMessage({
    id: "50",
    contenu: "bonjour",
    supprimer: async () => { supprime = true; },
  }));
  assert.strictEqual(resultat, false);
  assert.strictEqual(supprime, false);
  assert.strictEqual(entrees.length, 0);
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
