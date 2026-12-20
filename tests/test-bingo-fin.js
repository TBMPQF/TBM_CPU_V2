"use strict";
// Tests de la fin d'une manche de bingo : un indice remplace le précédent, et à la fin il ne reste que le message de fin
// (départ, indice affiché et toutes les propositions, y compris celle du gagnant, sont supprimés).
// Lancement : node tests/test-bingo-fin.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, les méthodes des modèles sont remplacées par des faux,
// et les minuteurs d'indices sont déclenchés par le test (les pauses courtes sont immédiates).
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { EventEmitter } = require("events");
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

const Bingo = require(path.join(RACINE, "models", "bingo.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const User = require(path.join(RACINE, "models", "experience.js"));
const { lancerJeuBingo, ETAT_DB } = require(path.join(RACINE, "bingoFunctions.js"));
// Les Falconix du serveur se lisent avant la phrase du gagnant : sans réglage, ils restent actifs.
const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
configServeur.configServeur = async () => null;

const GUILD_ID = "G1";
const SALON_ID = "C1";

const vraiSetTimeout = global.setTimeout;
const vraiClearTimeout = global.clearTimeout;
const vraiRandom = Math.random;
let minuteurs = [];

// Les délais d'un indice (1 minute et plus) sont gardés : le test les déclenche lui-même. Les pauses courtes sont immédiates.
function installerMinuteurs() {
  global.setTimeout = (fonction, delai, ...args) => {
    if (delai >= 60000) {
      const minuteur = { fonction, delai, annule: false };
      minuteurs.push(minuteur);
      return minuteur;
    }
    vraiSetTimeout(() => fonction(...args), 0);
    return null;
  };
  global.clearTimeout = (minuteur) => { if (minuteur) minuteur.annule = true; };
}
function restaurerMinuteurs() {
  global.setTimeout = vraiSetTimeout;
  global.clearTimeout = vraiClearTimeout;
  Math.random = vraiRandom;
}

// Premier tirage : le nombre mystère vaut 251 (floor(0.5 × 500) + 1). Les tirages suivants restent aléatoires.
function fixerNombreMystere() {
  let premier = true;
  Math.random = () => {
    if (premier) { premier = false; return 0.5; }
    return vraiRandom();
  };
}

function attendre(ms = 60) {
  return new Promise((resolve) => vraiSetTimeout(resolve, ms));
}

function creerSalon() {
  const registre = new Map();
  let compteur = 0;
  const salon = {
    id: SALON_ID,
    name: "bingo",
    type: ChannelType.GuildText,
    registre,
    collecteur: null,
    messages: {
      // Un identifiant renvoie le message s'il existe encore ; sinon, rien (comme Discord).
      fetch: async (arg) => {
        if (typeof arg === "string") {
          const message = registre.get(arg);
          return message && !message.supprime ? message : null;
        }
        return new Map(); // aucun ancien message de bingo à nettoyer au départ
      },
    },
    setRateLimitPerUser: async () => {},
    send: async (contenu) => {
      compteur += 1;
      const id = `m${compteur}`;
      const message = {
        id,
        content: contenu.content,
        allowedMentions: contenu.allowedMentions,
        embeds: contenu.embeds,
        supprime: false,
        delete: async () => {
          if (message.supprime) throw new Error("message déjà supprimé");
          message.supprime = true;
        },
      };
      registre.set(id, message);
      return message;
    },
    createMessageCollector: () => {
      salon.collecteur = new EventEmitter();
      salon.collecteur.stop = () => setImmediate(() => salon.collecteur.emit("end", new Map(), "found"));
      return salon.collecteur;
    },
    messagesVisibles: () => [...registre.values()].filter((message) => !message.supprime),
  };
  return salon;
}

// Proposition d'un membre : elle est enregistrée dans le salon pour pouvoir être retrouvée puis supprimée.
function proposition(salon, id, contenu, auteur) {
  const message = {
    id,
    content: contenu,
    author: auteur,
    guild: { id: GUILD_ID },
    supprime: false,
    delete: async () => { message.supprime = true; },
  };
  salon.registre.set(id, message);
  return message;
}

function membre(id, tag) {
  return { id, tag, bot: false, displayAvatarURL: () => `https://cdn.example.invalid/${id}.png` };
}

// Description du message de victoire : celui dont l'auteur affiché est le gagnant (sans indice, son numéro n'est pas m4).
function descriptionDuGagnant(salon, tag) {
  const victoire = [...salon.registre.values()].find((message) => message.embeds?.[0]?.data?.author?.name?.includes(tag));
  assert.ok(victoire, "le message de victoire est publié");
  return victoire.embeds[0].data.description;
}

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Lance une manche : la base et les XP sont remplacées, le salon et le serveur sont fictifs.
async function lancerManche(extra = {}) {
  const salon = creerSalon();
  const guild = {
    id: GUILD_ID,
    channels: { cache: new Map([[SALON_ID, salon]]), fetch: async () => new Map() },
    members: { fetch: async () => null },
    ...extra,
  };
  const bot = { guilds: { cache: new Map([[GUILD_ID, guild]]) } };
  minuteurs = [];
  fixerNombreMystere();
  await lancerJeuBingo(GUILD_ID, bot);
  return { salon, collecteur: salon.collecteur };
}

function avecBaseFictive(fonction) {
  return avecFaux([
    [ServerConfig, "findOne", async () => ({ bingoChannelID: SALON_ID })],
    [Bingo, "findOne", async () => ({ etat: ETAT_DB.ACTIF, bingoChannelName: "bingo" })],
    [Bingo, "updateOne", async () => ({})],
    [User, "findOneAndUpdate", async () => ({ xp: 0, falconix: 0 })],
  ], async () => {
    installerMinuteurs();
    try {
      return await fonction();
    } finally {
      restaurerMinuteurs();
    }
  });
}

// Comme avecBaseFictive, avec des réglages propres au serveur (indices, XP, rôle…) lus dans la base.
function avecReglages(reglages, fonction) {
  return avecFaux([
    [ServerConfig, "findOne", async () => ({ bingoChannelID: SALON_ID })],
    [Bingo, "findOne", async () => ({ etat: ETAT_DB.ACTIF, bingoChannelName: "bingo", ...reglages })],
    [Bingo, "updateOne", async () => ({})],
    [User, "findOneAndUpdate", async () => ({ xp: 0, falconix: 0 })],
  ], async () => {
    installerMinuteurs();
    try {
      return await fonction();
    } finally {
      restaurerMinuteurs();
    }
  });
}

// Une manche où Alice participe sans gagner : renvoie les montants d'XP versés aux participants.
async function verifierXP(attendu) {
  const xp = [];
  const fauxBase = User.findOneAndUpdate;
  User.findOneAndUpdate = async (filtre, maj, options) => {
    if (maj?.$inc && "xp" in maj.$inc) xp.push(maj.$inc.xp);
    return fauxBase(filtre, maj, options);
  };
  try {
    const { salon, collecteur } = await lancerManche();
    collecteur.emit("collect", proposition(salon, "p-alice", "100", membre("A", "Alice#0001")));
    await attendre();
    collecteur.emit("end", new Map(), "time");
    await attendre(150);
    assert.deepStrictEqual(xp, attendu);
  } finally {
    User.findOneAndUpdate = fauxBase;
  }
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("gagnant : l'indice 2 supprime l'indice 1, et à la fin il ne reste que le message de fin", () => avecBaseFictive(async () => {
  const { salon, collecteur } = await lancerManche();
  assert.strictEqual(salon.registre.get("m1").supprime, false, "le message de départ est publié");

  collecteur.emit("collect", proposition(salon, "p-alice", "100", membre("A", "Alice#0001")));
  await attendre();

  await minuteurs[0].fonction(); // indice 1 : m2
  await minuteurs[1].fonction(); // indice 2 : m3, qui doit faire disparaître m2
  assert.strictEqual(salon.registre.get("m2").supprime, true, "l'indice 1 est supprimé quand l'indice 2 arrive");
  assert.strictEqual(salon.registre.get("m3").supprime, false, "l'indice 2 reste affiché");

  collecteur.emit("collect", proposition(salon, "p-bob", "251", membre("B", "Bob#0002")));
  await attendre(150);

  // Le message de fin (m4) est le seul visible : départ, indice, propositions et proposition gagnante sont supprimés.
  assert.deepStrictEqual(salon.messagesVisibles().map((m) => m.id), ["m4"]);
  assert.ok(salon.registre.get("m4").embeds[0].data.author.name.includes("Bob#0002"), "le message de fin annonce le gagnant");
  assert.strictEqual(salon.registre.get("p-bob").supprime, true, "le message du nombre du gagnant est supprimé");
  assert.strictEqual(minuteurs[2].annule, true, "les indices restants sont annulés");
  assert.strictEqual(minuteurs[3].annule, true, "les indices restants sont annulés");
}));

test("gagnant, Falconix actifs : le montant remplace « X Falconix » et une seule écriture verse les Falconix", () => avecBaseFictive(async () => {
  const versements = [];
  const fauxBase = User.findOneAndUpdate;
  User.findOneAndUpdate = async (filtre, maj, options) => {
    if (maj?.$inc && "falconix" in maj.$inc) versements.push(maj.$inc.falconix);
    return fauxBase(filtre, maj, options);
  };
  try {
    const { salon, collecteur } = await lancerManche();
    collecteur.emit("collect", proposition(salon, "p-bob", "251", membre("B", "Bob#0002")));
    await attendre(150);

    assert.strictEqual(versements.length, 1, "le gagnant reçoit ses Falconix en une seule écriture");
    const description = descriptionDuGagnant(salon, "Bob#0002");
    assert.ok(!description.includes("X Falconix"), `le montant doit remplacer « X Falconix » : ${description}`);
    assert.ok(/`\d+(?:[.,]\d+)?` Falconix/.test(description), `montant absent de la phrase : ${description}`);
  } finally {
    User.findOneAndUpdate = fauxBase;
  }
}));

test("gagnant, Falconix coupés sur le serveur : aucun Falconix versé, et une phrase sans récompense", () => avecBaseFictive(async () => {
  const versements = [];
  const fauxBase = User.findOneAndUpdate;
  User.findOneAndUpdate = async (filtre, maj, options) => {
    if (maj?.$inc && "falconix" in maj.$inc) versements.push(maj.$inc.falconix);
    return fauxBase(filtre, maj, options);
  };
  const lectureServeur = configServeur.configServeur;
  configServeur.configServeur = async () => ({ falconixActif: false });
  try {
    const { salon, collecteur } = await lancerManche();
    collecteur.emit("collect", proposition(salon, "p-bob", "251", membre("B", "Bob#0002")));
    await attendre(150);

    assert.deepStrictEqual(versements, [], "aucun Falconix n'est versé");
    const description = descriptionDuGagnant(salon, "Bob#0002");
    assert.ok(description.includes("251"), `la phrase annonce le numéro : ${description}`);
    assert.ok(!description.includes("Falconix"), `la phrase ne parle pas de Falconix : ${description}`);
  } finally {
    User.findOneAndUpdate = fauxBase;
    configServeur.configServeur = lectureServeur;
  }
}));

test("sans gagnant : le message de défaite reste seul, et un indice arrivant après la fin n'est pas publié", () => avecBaseFictive(async () => {
  const { salon, collecteur } = await lancerManche();

  collecteur.emit("collect", proposition(salon, "p-alice", "100", membre("A", "Alice#0001")));
  await attendre();
  await minuteurs[0].fonction(); // indice 1 : m2

  collecteur.emit("end", new Map(), "time");
  await attendre(150);

  // Le message de défaite (m3) est envoyé à la fin : il est le seul visible.
  const visibles = salon.messagesVisibles();
  assert.deepStrictEqual(visibles.map((m) => m.id), ["m3"]);
  assert.ok(visibles[0].embeds[0].data.title.includes("erminé"), "le message de défaite reste");

  // Un indice qui arrive après la fin ne doit rien envoyer, pas même un message supprimé aussitôt.
  await minuteurs[1].fonction();
  assert.strictEqual(salon.registre.has("m4"), false, "aucun indice n'est envoyé après la fin");
  assert.deepStrictEqual(salon.messagesVisibles().map((m) => m.id), ["m3"]);
}));

test("indices désactivés : aucun minuteur d'indice, et seul le message de fin reste", () => avecReglages({ indices: [] }, async () => {
  const { salon, collecteur } = await lancerManche();
  assert.strictEqual(minuteurs.length, 0, "aucun indice n'est programmé");

  collecteur.emit("collect", proposition(salon, "p-bob", "251", membre("B", "Bob#0002")));
  await attendre(150);
  assert.deepStrictEqual(salon.messagesVisibles().map((m) => m.id), ["m2"], "seul le message de fin reste");
}));

test("XP de participation : chaque participant reçoit le montant réglé", () => avecReglages({ xpParticipation: 100 }, () => verifierXP([100])));

test("XP de participation à 0 : aucune XP n'est versée, même aux participants", () => avecReglages({ xpParticipation: 0 }, () => verifierXP([])));

test("rôle mentionné : le message de départ mentionne ce rôle, et seul ce rôle est notifié", () => avecReglages({ roleID: "555" }, async () => {
  const { salon, collecteur } = await lancerManche({ roles: { cache: new Map([["555", { id: "555" }]]) } });
  const depart = salon.registre.get("m1");
  assert.strictEqual(depart.content, "<@&555>");
  assert.deepStrictEqual(depart.allowedMentions, { roles: ["555"] });
  // La manche doit être terminée : sinon le serveur reste marqué « en cours » pour les tests suivants.
  collecteur.emit("end", new Map(), "time");
  await attendre(150);
}));

test("historique : la manche gagnée est ajoutée à l'historique, avec un plafond de cinq manches", () => avecReglages({}, async () => {
  const ecritures = [];
  const fauxMiseAJour = Bingo.updateOne;
  Bingo.updateOne = async (filtre, maj) => { ecritures.push(maj); return {}; };
  try {
    const { salon, collecteur } = await lancerManche();
    collecteur.emit("collect", proposition(salon, "p-bob", "251", membre("B", "Bob#0002")));
    await attendre(150);
    const ajout = ecritures.find((maj) => maj?.$push?.historique);
    assert.ok(ajout, "la manche est ajoutée à l'historique");
    assert.strictEqual(ajout.$push.historique.$slice, -5);
    assert.strictEqual(ajout.$push.historique.$each[0].gagnantID, "B");
    assert.strictEqual(ajout.$push.historique.$each[0].numero, 251);
  } finally {
    Bingo.updateOne = fauxMiseAJour;
  }
}));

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
