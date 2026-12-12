"use strict";
// Tests du message d'arrivée : il part sans image ni fichier joint, et une arrivée sans salon de bienvenue se termine
// sans erreur. La carte d'accueil a été retirée.
// Lancement : node tests/test-bienvenue.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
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

const moderation = require(path.join(RACINE, "utils", "moderation.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const User = require(path.join(RACINE, "models", "experience.js"));
// L'anti-raid lit la base : il est remplacé pour laisser passer tous les membres. Il doit l'être avant le chargement de l'événement.
moderation.traiterArriveeAntiRaid = async () => false;
const bienvenue = require(path.join(RACINE, "Events", "guildMemberAdd.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON_BIENVENUE = "100000000000000002";
const ID_MEMBRE = "100000000000000010";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

function membreFactice() {
  return {
    id: ID_MEMBRE,
    displayName: "Ben",
    user: { id: ID_MEMBRE, username: "ben", displayAvatarURL: () => "https://cdn.exemple.test/avatar.png" },
    roles: { add: async () => {} },
    guild: {
      id: ID_SERVEUR,
      name: "TBM",
      memberCount: 42,
      roles: { cache: new Map(), fetch: async () => null },
      channels: { cache: new Map() },
    },
  };
}

// Un salon de bienvenue : les envois sont notés.
function salonFactice() {
  const salon = {
    envois: [],
    send: async (envoi) => {
      salon.envois.push(envoi);
      return envoi;
    },
  };
  return salon;
}

function botAvecSalon(salon) {
  return { channels: { cache: new Map([[ID_SALON_BIENVENUE, salon]]) } };
}

const configFactice = {
  serverID: ID_SERVEUR,
  welcomeChannelID: ID_SALON_BIENVENUE,
  reglementChannelID: null,
  roleChannelID: null,
  roleWelcomeID: null,
  roleWelcomeName: null,
};

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("arrivée : le message part sans image ni fichier joint", async () => {
  const salon = salonFactice();
  await avecFaux([
    [ServerConfig, "findOne", async () => configFactice],
    [User, "findOne", async () => ({})],
  ], () => bienvenue.execute(membreFactice(), botAvecSalon(salon)));

  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(salon.envois[0].files, undefined);
  assert.strictEqual(salon.envois[0].embeds[0].data.image, undefined);
});

test("arrivée : sans salon de bienvenue configuré, l'arrivée se termine sans erreur", async () => {
  await avecFaux([
    [ServerConfig, "findOne", async () => configFactice],
    [User, "findOne", async () => ({})],
  ], () => bienvenue.execute(membreFactice(), { channels: { cache: new Map() } }));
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
