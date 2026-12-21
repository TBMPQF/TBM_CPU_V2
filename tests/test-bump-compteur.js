"use strict";
// Tests du compteur de bumps : chaque bump Disboard ajoute 25 XP et 1 bump au membre qui a lancé la commande,
// et le message de remerciement reprend une phrase aléatoire avec la mention du membre.
// Lancement : node tests/test-bump-compteur.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé et les méthodes des modèles sont remplacées par des faux.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");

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

const User = require(path.join(RACINE, "models", "experience.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const messagesRandom = require(path.join(RACINE, "models", "messageRandom.js"));
const CommandePersonnalisee = require(path.join(RACINE, "models", "commandesPersonnalisees.js"));
const messageCreate = require(path.join(RACINE, "Events", "messageCreate.js"));

// Aucune commande personnalisée sur les serveurs de ce test : la base n'est pas interrogée.
CommandePersonnalisee.find = () => ({ lean: async () => [] });

const ID_DISBOARD = "302050872383242240";
const ID_SERVEUR = "G1";
const ID_SALON_IMPLICATIONS = "I1";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Message de Disboard confirmant un bump, lancé par le membre donné (via la commande slash).
function bumpDisboard(idMembre) {
  return {
    embeds: [{ description: "Bump effectué ! Merci de ton soutien." }],
    author: { id: ID_DISBOARD, bot: true },
    interaction: { user: { id: idMembre } },
    guild: { id: ID_SERVEUR, channels: { cache: new Map() } },
    delete: async () => {},
  };
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("un bump ajoute 25 XP, 25 XP de carrière et un bump au membre qui l'a lancé", async () => {
  const appels = [];
  const salonImplications = {
    send: async (texte) => { appels.push({ texte }); return { id: "remerciement" }; },
    messages: { fetch: async () => null },
  };
  const message = bumpDisboard("U1");
  message.guild.channels.cache.set(ID_SALON_IMPLICATIONS, salonImplications);

  await avecFaux([
    [User, "findOneAndUpdate", async (filtre, miseAJour) => { appels.push({ filtre, miseAJour }); return {}; }],
    [ServerConfig, "findOne", async () => ({ implicationsChannelID: ID_SALON_IMPLICATIONS, lastBumpMessageID: null, save: async () => {} })],
  ], async () => {
    await messageCreate.execute(message, {});
  });

  const miseAJour = appels.find((a) => a.miseAJour);
  assert.deepStrictEqual(miseAJour.filtre, { userID: "U1", serverID: ID_SERVEUR });
  assert.deepStrictEqual(miseAJour.miseAJour, { $inc: { xp: 25, careerXP: 25, bumps: 1 } });
});

test("le remerciement reprend une phrase de la liste avec la mention du membre", async () => {
  const appels = [];
  const salonImplications = {
    send: async (texte) => { appels.push(texte); return { id: "remerciement" }; },
    messages: { fetch: async () => null },
  };
  const message = bumpDisboard("U2");
  message.guild.channels.cache.set(ID_SALON_IMPLICATIONS, salonImplications);

  // Tirage fixé sur la première phrase, qui porte la mention. Certaines phrases de la liste (la 29e)
  // n'ont pas de `<USER_MENTION>` : sans ce tirage fixé, le test échouait une fois sur quatre-vingts.
  const aleaOriginal = Math.random;
  Math.random = () => 0;
  try {
    await avecFaux([
      [User, "findOneAndUpdate", async () => ({})],
      [ServerConfig, "findOne", async () => ({ implicationsChannelID: ID_SALON_IMPLICATIONS, lastBumpMessageID: null, save: async () => {} })],
    ], async () => {
      await messageCreate.execute(message, {});
    });
  } finally {
    Math.random = aleaOriginal;
  }

  assert.strictEqual(appels.length, 1);
  assert.ok(appels[0].includes("<@U2>"), "la mention du membre est présente");
  const attendus = messagesRandom.bump.map((modele) => modele.replace("<USER_MENTION>", "<@U2>"));
  assert.ok(attendus.includes(appels[0]), "le texte vient de la liste des phrases de bump");
  assert.strictEqual(appels[0], attendus[0], "tirage fixé : c'est la première phrase");
});

test("un message ordinaire d'un bot n'ajoute ni XP ni bump", async () => {
  let appels = 0;
  const message = {
    embeds: [],
    author: { id: "autre-bot", bot: true },
    interaction: null,
    guild: { id: ID_SERVEUR, channels: { cache: new Map() } },
    delete: async () => {},
  };

  await avecFaux([
    [User, "findOneAndUpdate", async () => { appels += 1; return {}; }],
  ], async () => {
    await messageCreate.execute(message, {});
  });

  assert.strictEqual(appels, 0);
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
