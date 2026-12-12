"use strict";
// Tests du départ d'un membre : chaque nettoyage vise le bon modèle avec les bons champs, les tickets ouverts par le membre
// sont fermés (ceux des autres non), et les salons vocaux qu'il a créés sont supprimés.
// Lancement : node tests/test-depart-membre.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { ChannelType } = require("discord.js");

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

const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const User = require(path.join(RACINE, "models", "experience.js"));
const SearchMateMessage = require(path.join(RACINE, "models", "searchMate.js"));
const Suggestion = require(path.join(RACINE, "models", "suggestion.js"));
const VocalChannel = require(path.join(RACINE, "models", "vocalGames.js"));
const Warning = require(path.join(RACINE, "models", "warns.js"));
const ApexStats = require(path.join(RACINE, "models", "apexStats.js"));
const TwitchStreamers = require(path.join(RACINE, "models", "TwitchStreamers.js"));
const { ticketTopic } = require(path.join(RACINE, "utils", "tickets.js"));
const departMembre = require(path.join(RACINE, "Events", "guildMemberRemove.js"));

const ID_SERVEUR = "100000000000000001";
const ID_MEMBRE = "100000000000000002";
const ID_AUTRE = "100000000000000003";

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Remplace les méthodes données par des faux qui notent leurs appels, puis rétablit les originales.
async function avecFaux(remplacements, fonction) {
  const restaurations = [];
  const appels = {};
  for (const [cle, objet, methode, implementation] of remplacements) {
    const possedeDirectement = Object.prototype.hasOwnProperty.call(objet, methode);
    const original = objet[methode];
    appels[cle] = [];
    objet[methode] = (...args) => { appels[cle].push(args); return implementation(...args); };
    restaurations.push(() => { if (possedeDirectement) objet[methode] = original; else delete objet[methode]; });
  }
  try {
    return await fonction(appels);
  } finally {
    restaurations.reverse().forEach((restaurer) => restaurer());
  }
}

// Les réponses par défaut : aucune donnée, sauf les salons vocaux et les recherches passés en option.
function fauxDepart({ vocaux = [], recherches = [] } = {}) {
  return [
    ["serverConfig.findOne", ServerConfig, "findOne", async () => ({ serverID: ID_SERVEUR, logChannelID: null })],
    ["user.findOneAndDelete", User, "findOneAndDelete", async () => null],
    ["searchMate.find", SearchMateMessage, "find", async () => recherches],
    ["searchMate.deleteMany", SearchMateMessage, "deleteMany", async () => ({})],
    ["suggestions.deleteMany", Suggestion, "deleteMany", async () => ({})],
    ["vocaux.find", VocalChannel, "find", async () => vocaux],
    ["vocaux.deleteMany", VocalChannel, "deleteMany", async () => ({})],
    ["avertissements.deleteMany", Warning, "deleteMany", async () => ({})],
    ["apex.deleteMany", ApexStats, "deleteMany", async () => ({})],
    ["twitch.deleteMany", TwitchStreamers, "deleteMany", async () => ({})],
  ];
}

// Un salon qui note ses suppressions. Il appartient à la guilde fictive créée par faitDepart.
function faitSalon(id, proprietes = {}) {
  const salon = {
    id, name: `salon-${id}`, topic: null, type: ChannelType.GuildText,
    messages: { fetch: async () => null },
    ...proprietes,
    suppressions: [],
  };
  salon.delete = async (raison) => { salon.suppressions.push(raison ?? null); return salon; };
  return salon;
}

function faitDepart(salonsDeLaGuilde = []) {
  const guilde = { id: ID_SERVEUR, name: "Serveur test", channels: { cache: new Map() } };
  for (const salon of salonsDeLaGuilde) {
    salon.guild = guilde;
    guilde.channels.cache.set(salon.id, salon);
  }
  const membre = {
    id: ID_MEMBRE,
    guild: guilde,
    user: { id: ID_MEMBRE, username: "departi", displayAvatarURL: () => "https://cdn.example.test/a.png" },
  };
  const bot = { channels: { cache: new Map() } };
  return { membre, bot };
}

test("départ : chaque nettoyage vise son modèle avec les bons champs", async () => {
  const { membre, bot } = faitDepart();
  await avecFaux(fauxDepart(), async (appels) => {
    await departMembre.execute(membre, bot);
    assert.deepStrictEqual(appels["user.findOneAndDelete"], [[{ serverID: ID_SERVEUR, userID: ID_MEMBRE }]]);
    assert.deepStrictEqual(appels["searchMate.deleteMany"], [[{ userId: ID_MEMBRE, guildId: ID_SERVEUR }]]);
    assert.deepStrictEqual(appels["suggestions.deleteMany"], [[{ userID: ID_MEMBRE, serverID: ID_SERVEUR }]]);
    assert.deepStrictEqual(appels["vocaux.deleteMany"], [[{ userId: ID_MEMBRE, guildId: ID_SERVEUR }]]);
    assert.deepStrictEqual(appels["avertissements.deleteMany"], [[{ userId: ID_MEMBRE, guildId: ID_SERVEUR }]]);
    assert.deepStrictEqual(appels["apex.deleteMany"], [[{ discordId: ID_MEMBRE }]]);
    assert.deepStrictEqual(appels["twitch.deleteMany"], [[{ discordUserID: ID_MEMBRE, serverID: ID_SERVEUR }]]);
  });
});

test("départ : seuls les tickets ouverts par le membre sont fermés", async () => {
  const ticketDuMembre = faitSalon("300", { topic: ticketTopic(ID_MEMBRE) });
  const ticketDUnAutre = faitSalon("301", { topic: ticketTopic(ID_AUTRE) });
  const salonNormal = faitSalon("302", { topic: "Discussion générale" });
  const { membre, bot } = faitDepart([ticketDuMembre, ticketDUnAutre, salonNormal]);
  await avecFaux(fauxDepart(), async () => {
    await departMembre.execute(membre, bot);
  });
  assert.deepStrictEqual(ticketDuMembre.suppressions, ["Suppression automatique : membre parti du serveur."]);
  assert.deepStrictEqual(ticketDUnAutre.suppressions, []);
  assert.deepStrictEqual(salonNormal.suppressions, []);
});

test("départ : le salon vocal créé par le membre est supprimé", async () => {
  const vocal = faitSalon("400", { type: ChannelType.GuildVoice });
  const { membre, bot } = faitDepart([vocal]);
  bot.channels.cache.set(vocal.id, vocal);
  await avecFaux(fauxDepart({ vocaux: [{ channelId: "400" }] }), async () => {
    await departMembre.execute(membre, bot);
  });
  assert.deepStrictEqual(vocal.suppressions, ["Suppression auto (créateur parti du serveur)."]);
});

test("départ : les messages de recherche du membre sont supprimés", async () => {
  const message = { supprime: false, delete: async () => { message.supprime = true; } };
  const salon = faitSalon("500", { messages: { fetch: async (id) => (id === "501" ? message : null) } });
  const { membre, bot } = faitDepart([salon]);
  bot.channels.cache.set(salon.id, salon);
  await avecFaux(fauxDepart({ recherches: [{ channelId: "500", messageId: "501" }] }), async () => {
    await departMembre.execute(membre, bot);
  });
  assert.strictEqual(message.supprime, true);
});

test("départ : un membre sans aucune donnée ne fait pas échouer le départ", async () => {
  const { membre, bot } = faitDepart();
  await avecFaux(fauxDepart(), async () => {
    await departMembre.execute(membre, bot);
  });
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
