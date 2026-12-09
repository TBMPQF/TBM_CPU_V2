"use strict";
// Tests du routage des interactions après le découpage de Events/interactionCreate.js : chaque bouton arrive
// à la bonne fonction, et les identifiants SUGG_ suivent le bon chemin (SUGG_DESAC n'est pas avalé par
// gererActionSuggestion). Lancement : node tests/test-routage-interactions.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json et mongoose sont remplacés, et les actions sont des espions.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");
const INTERACTION_CREATE = path.join(RACINE, "Events", "interactionCreate.js");

// config.json est généré au démarrage du conteneur : toute requête vers config (depuis n'importe quel module
// du dépôt) reçoit le faux avant le chargement de interactionCreate.js.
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

// Pas de connexion à la base : interactionCreate.js appelle mongoose.connect au chargement.
require("mongoose").connect = async () => {};

// Espions : les vraies actions ne tournent pas, on note seulement quelle fonction a été appelée.
const appels = [];
const signalements = [];
function espionner(module, nom) {
  module[nom] = async () => { appels.push(nom); };
}

const suggestions = require(path.join(RACINE, "interactions", "suggestions.js"));
const bingo = require(path.join(RACINE, "interactions", "bingo.js"));
const recherche = require(path.join(RACINE, "interactions", "recherche.js"));
const erreurs = require(path.join(RACINE, "utils", "erreursInteraction.js"));

espionner(suggestions, "reinitialiserSalonSuggestions");
espionner(bingo, "choisirSalonBingo");
espionner(bingo, "activerBingo");
espionner(bingo, "desactiverBingo");
espionner(bingo, "reinitialiserBingo");
espionner(recherche, "handleCancelSearch");
espionner(recherche, "rechercherApex");
espionner(recherche, "rechercherCod");
espionner(recherche, "ouvrirVocalApex");
espionner(recherche, "ouvrirVocalCod");
erreurs.signalerErreur = async (interaction, erreur) => { signalements.push(erreur); };

// Les espions doivent être en place avant le chargement : interactionCreate.js lit ces fonctions à ce moment-là.
const interactionCreate = require(INTERACTION_CREATE);
const bot = { commands: new Map() };

// Interaction factice : un bouton sur un serveur. Les autres types de composants répondent « non ».
function fausseInteraction(customId) {
  const reponses = [];
  return {
    customId,
    reponses,
    user: { id: "membre" },
    guild: { id: "serveur" },
    channel: { id: "salon" },
    client: { user: { id: "bot" }, channels: { cache: new Map(), fetch: async () => null } },
    deferred: false,
    replied: false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isModalSubmit: () => false,
    isCommand: () => false,
    reply: async (options) => { reponses.push(options); return {}; },
  };
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Routes déplacées (plus CANCEL_SEARCH_, restée dans le dispatch) : seule la bonne fonction est appelée.
const routes = [
  ["BINGO_BUTTON", "choisirSalonBingo"],
  ["BINGO_PUSH", "activerBingo"],
  ["BINGO_DISABLE", "desactiverBingo"],
  ["BINGO_DESAC", "reinitialiserBingo"],
  ["SUGG_DESAC", "reinitialiserSalonSuggestions"],
  ["SEARCHMATE_APEX_BUTTON", "rechercherApex"],
  ["SEARCHMATE_COD_BUTTON", "rechercherCod"],
  ["OPENVOC_APEX_BUTTON", "ouvrirVocalApex"],
  ["OPENVOC_COD_BUTTON", "ouvrirVocalCod"],
  ["CANCEL_SEARCH_12345", "handleCancelSearch"],
];
for (const [customId, attendu] of routes) {
  test(`${customId} → ${attendu}`, async () => {
    const interaction = fausseInteraction(customId);
    await interactionCreate.execute(interaction, bot);
    assert.deepStrictEqual(appels, [attendu]);
    assert.deepStrictEqual(signalements.map((erreur) => erreur.message), []);
    assert.deepStrictEqual(interaction.reponses, []);
  });
}

// Actions de suggestion à 3 ou 4 segments : traitées par gererActionSuggestion (action inconnue, une seule réponse)
// et jamais transmises à une autre route.
for (const customId of ["SUGG_INCONNU_12345", "SUGG_INCONNU_ACTION_12345"]) {
  test(`${customId} : action inconnue, une réponse, aucune autre route`, async () => {
    const interaction = fausseInteraction(customId);
    await interactionCreate.execute(interaction, bot);
    assert.deepStrictEqual(appels, []);
    assert.deepStrictEqual(signalements.map((erreur) => erreur.message), []);
    assert.strictEqual(interaction.reponses.length, 1);
    assert.match(interaction.reponses[0].content, /Action inconnue/);
  });
}

test("identifiant sans route : rien n'est appelé, rien n'est signalé", async () => {
  const interaction = fausseInteraction("INCONNU_BUTTON");
  await interactionCreate.execute(interaction, bot);
  assert.deepStrictEqual(appels, []);
  assert.deepStrictEqual(signalements.map((erreur) => erreur.message), []);
  assert.deepStrictEqual(interaction.reponses, []);
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    appels.length = 0;
    signalements.length = 0;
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
