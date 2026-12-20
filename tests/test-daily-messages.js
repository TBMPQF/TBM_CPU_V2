"use strict";
// Réponse du bonus quotidien quand il a déjà été récupéré : une formulation tirée au hasard, avec la durée restante.
// Lancement : node tests/test-daily-messages.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, le chargement d'image est remplacé, et la fiche du membre est un faux.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { MessageFlags } = require("discord.js");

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

// Le chargement d'image est remplacé avant de charger le quotidien, qui reprend ces fonctions au chargement.
const canvas = require("@napi-rs/canvas");
canvas.loadImage = async () => canvas.createCanvas(2, 2);
const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
configServeur.configServeur = async () => null;

const User = require(path.join(RACINE, "models", "experience.js"));
const messagesRandom = require(path.join(RACINE, "models", "messageRandom.js"));
const daily = require(path.join(RACINE, "interactions", "daily.js"));

const HEURE = 60 * 60 * 1000;
const ATTENTE = messagesRandom.DailyAttente;
const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Tirage forcé : 0 donne la première formulation, 0.999 la dernière.
async function avecHasard(valeur, fonction) {
  const hasardOriginal = Math.random;
  Math.random = () => valeur;
  try {
    return await fonction();
  } finally {
    Math.random = hasardOriginal;
  }
}

// Un membre qui a récupéré son bonus il y a une heure : la réclamation est refusée, avec la durée restante.
async function reclamerTropTot() {
  const userOriginal = User.findOne;
  User.findOne = async () => ({ lastDaily: new Date(Date.now() - HEURE), consecutiveDaily: 3, maxDaily: 3 });
  const reponses = [];
  const interaction = {
    guild: { id: "1" },
    user: { id: "2", username: "Alice" },
    reply: async (payload) => {
      reponses.push(payload);
      return payload;
    },
  };
  try {
    await daily.reclamerDailyXP(interaction, {});
  } finally {
    User.findOne = userOriginal;
  }
  assert.strictEqual(reponses.length, 1, "une seule réponse");
  return reponses[0];
}

// La durée affichée entre gras, et la formulation complète, avec la durée remplacée par <TEMPS> pour la comparer à la liste.
function formulation(reponse) {
  const duree = reponse.content.match(/\*\*(.+?)\*\*/)[1];
  return { duree, modele: reponse.content.replace(`**${duree}**`, "**<TEMPS>**") };
}

test("chaque formulation garde la durée une seule fois, en gras, et aucun autre marqueur", () => {
  assert.ok(ATTENTE.length >= 5, "plusieurs formulations");
  for (const message of ATTENTE) {
    assert.strictEqual(message.split("<TEMPS>").length - 1, 1, `un seul <TEMPS> : ${message}`);
    assert.ok(message.includes("**<TEMPS>**"), `la durée est en gras : ${message}`);
    assert.strictEqual(message.split("**").length - 1, 2, `une seule mise en gras : ${message}`);
    assert.deepStrictEqual(message.match(/<[A-Z_]+>/g), ["<TEMPS>"], `marqueur inconnu : ${message}`);
  }
});

test("aucune formulation n'est en double", () => {
  assert.strictEqual(new Set(ATTENTE).size, ATTENTE.length);
});

test("le message reste éphémère, affiche la durée restante, et change selon le hasard", async () => {
  const premier = await avecHasard(0, reclamerTropTot);
  const dernier = await avecHasard(0.999, reclamerTropTot);
  assert.strictEqual(premier.flags, MessageFlags.Ephemeral);
  assert.ok(/seconde/.test(formulation(premier).duree), `durée restante affichée : ${formulation(premier).duree}`);
  assert.strictEqual(formulation(premier).modele, ATTENTE[0]);
  assert.strictEqual(formulation(dernier).modele, ATTENTE[ATTENTE.length - 1]);
  assert.notStrictEqual(formulation(premier).modele, formulation(dernier).modele);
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
