"use strict";
// Tests du message « Je viens tout juste de me connecter » : édité à chaque démarrage, jamais reposté, identifiant gardé en base.
// Lancement : node tests/test-message-connexion.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle sont remplacées par des faux pendant chaque test.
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

const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const { TEXTE_CONNEXION, publierMessageConnexion } = require(path.join(RACINE, "utils", "messageConnexion.js"));

const ID_BOT = "100000000000000099";
const ID_AUTRE = "100000000000000098";
const ID_SERVEUR = "100000000000000001";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Un message du salon. « edit » et « delete » sont notés ; « echec » fait échouer la modification.
function messageFactice(id, { auteur = ID_BOT, texte = TEXTE_CONNEXION, echec = false } = {}) {
  const message = {
    id,
    author: { id: auteur },
    embeds: [{ description: texte }],
    modifications: [],
    supprime: false,
    edit: async (contenu) => {
      if (echec) throw new Error("Unknown Message");
      message.modifications.push(contenu);
      return message;
    },
    delete: async () => {
      message.supprime = true;
      return message;
    },
  };
  return message;
}

// Un salon : « recents » sont les derniers messages, du plus récent au plus ancien ; « connus » sont retrouvables
// par leur identifiant seulement, comme un message plus ancien que les 100 derniers.
function salonFactice({ recents = [], connus = [] } = {}) {
  const salon = {
    envois: [],
    messages: {
      fetch: async (argument) => {
        if (typeof argument === "string") {
          const trouve = [...recents, ...connus].find((message) => message.id === argument);
          if (!trouve) throw new Error("Unknown Message");
          return trouve;
        }
        return new Map(recents.map((message) => [message.id, message]));
      },
    },
    send: async (envoi) => {
      salon.envois.push(envoi);
      return messageFactice(`nouveau-${salon.envois.length}`);
    },
  };
  return salon;
}

// Lance la publication et renvoie son résultat et les écritures faites dans la configuration.
async function publier(salon, configuration = {}) {
  const ecritures = [];
  const resultat = await avecFaux(
    [[ServerConfig, "updateOne", async (filtre, maj) => {
      ecritures.push({ filtre, maj });
      return {};
    }]],
    () => publierMessageConnexion({
      salon,
      serverID: ID_SERVEUR,
      botId: ID_BOT,
      configuration: { serverID: ID_SERVEUR, journauxDesactives: [], ...configuration },
      origine: "prod",
      commit: "abc123",
    })
  );
  return { resultat, ecritures };
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("premier démarrage : aucun message de connexion, il est envoyé et son identifiant est gardé en base", async () => {
  const salon = salonFactice();
  const { resultat, ecritures } = await publier(salon);

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(salon.envois[0].embeds[0].data.description, TEXTE_CONNEXION);
  assert.deepStrictEqual(ecritures, [{ filtre: { serverID: ID_SERVEUR }, maj: { connexionMessageID: "nouveau-1" } }]);
});

test("démarrage suivant : le message enregistré est édité, il n'est ni reposté ni supprimé", async () => {
  const message = messageFactice("m1");
  const salon = salonFactice({ recents: [message] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1" });

  assert.strictEqual(resultat, "edite");
  assert.strictEqual(salon.envois.length, 0);
  assert.strictEqual(message.modifications.length, 1);
  assert.strictEqual(message.modifications[0].embeds[0].data.description, TEXTE_CONNEXION);
  assert.strictEqual(message.supprime, false);
  assert.deepStrictEqual(ecritures, []);
});

test("message enregistré plus ancien que les 100 derniers messages : il est retrouvé et édité", async () => {
  const message = messageFactice("m1");
  const salon = salonFactice({ recents: [], connus: [message] });
  const { resultat } = await publier(salon, { connexionMessageID: "m1" });

  assert.strictEqual(resultat, "edite");
  assert.strictEqual(message.modifications.length, 1);
  assert.strictEqual(salon.envois.length, 0);
});

test("message enregistré supprimé : le plus récent message de connexion est édité et devient l'enregistré", async () => {
  const recent = messageFactice("m2");
  const salon = salonFactice({ recents: [recent] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "absent" });

  assert.strictEqual(resultat, "edite");
  assert.strictEqual(recent.modifications.length, 1);
  assert.strictEqual(salon.envois.length, 0);
  assert.deepStrictEqual(ecritures, [{ filtre: { serverID: ID_SERVEUR }, maj: { connexionMessageID: "m2" } }]);
});

test("message impossible à modifier : un nouveau message est envoyé et enregistré", async () => {
  const message = messageFactice("m1", { echec: true });
  const salon = salonFactice({ recents: [message] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1" });

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(salon.envois.length, 1);
  assert.deepStrictEqual(ecritures, [{ filtre: { serverID: ID_SERVEUR }, maj: { connexionMessageID: "nouveau-1" } }]);
});

test("anciens doublons : un seul message de connexion reste, les autres sont retirés", async () => {
  const garde = messageFactice("m1");
  const vieux1 = messageFactice("m2");
  const vieux2 = messageFactice("m3");
  const salon = salonFactice({ recents: [garde, vieux1, vieux2] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1" });

  assert.strictEqual(resultat, "edite");
  assert.strictEqual(garde.modifications.length, 1);
  assert.strictEqual(vieux1.supprime, true);
  assert.strictEqual(vieux2.supprime, true);
  assert.strictEqual(salon.envois.length, 0);
  assert.deepStrictEqual(ecritures, []);
});

test("messages d'un autre auteur ou d'un autre texte : ignorés, jamais édités ni retirés", async () => {
  const autreAuteur = messageFactice("m1", { auteur: ID_AUTRE });
  const autreTexte = messageFactice("m2", { texte: "Bonjour" });
  const salon = salonFactice({ recents: [autreAuteur, autreTexte] });
  const { resultat } = await publier(salon);

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(autreAuteur.modifications.length, 0);
  assert.strictEqual(autreAuteur.supprime, false);
  assert.strictEqual(autreTexte.modifications.length, 0);
  assert.strictEqual(autreTexte.supprime, false);
  assert.strictEqual(salon.envois.length, 1);
});

test("connexion coupée dans /setconfig : rien n'est envoyé, édité ni retiré", async () => {
  const message = messageFactice("m1");
  const salon = salonFactice({ recents: [message] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1", journauxDesactives: ["connexion"] });

  assert.strictEqual(resultat, "desactive");
  assert.strictEqual(salon.envois.length, 0);
  assert.strictEqual(message.modifications.length, 0);
  assert.strictEqual(message.supprime, false);
  assert.deepStrictEqual(ecritures, []);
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
