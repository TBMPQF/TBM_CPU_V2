"use strict";
// Tests du message « Je viens tout juste de me connecter » : à chaque démarrage, l'ancien message est retiré et un nouveau
// est envoyé ; « NEW » apparaît dans le footer quand le commit a changé ; l'identifiant et le commit sont gardés en base.
// Lancement : node tests/test-message-connexion.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");

// Erreurs de la console : notées, pour que les échecs attendus restent silencieux.
const erreursConsole = [];
console.error = (...args) => erreursConsole.push(args.map(String).join(" "));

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
const { TEXTE_CONNEXION, MENTION_NOUVEAU, publierMessageConnexion } = require(path.join(RACINE, "utils", "messageConnexion.js"));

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

// Un message du salon. « suppressionImpossible » fait échouer la suppression, comme une permission manquante.
function messageFactice(id, { auteur = ID_BOT, texte = TEXTE_CONNEXION, suppressionImpossible = false } = {}) {
  const message = {
    id,
    author: { id: auteur },
    embeds: [{ description: texte }],
    supprime: false,
    suppressions: 0,
    delete: async () => {
      message.suppressions += 1;
      if (suppressionImpossible) throw new Error("Missing Permissions");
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
async function publier(salon, configuration = {}, commit = "abc123") {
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
      commit,
    })
  );
  return { resultat, ecritures };
}

const pied = (envoi) => envoi.embeds[0].data.footer.text;

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("premier démarrage : aucun message à retirer, le nouveau est envoyé et son identifiant et son commit sont gardés", async () => {
  const salon = salonFactice();
  const { resultat, ecritures } = await publier(salon);

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(salon.envois[0].embeds[0].data.description, TEXTE_CONNEXION);
  assert.ok(!pied(salon.envois[0]).includes(MENTION_NOUVEAU), pied(salon.envois[0]));
  assert.deepStrictEqual(ecritures, [{
    filtre: { serverID: ID_SERVEUR },
    maj: { $set: { connexionMessageID: "nouveau-1", connexionCommit: "abc123" } },
  }]);
});

test("redémarrage : l'ancien message est retiré et un nouveau est envoyé, sans « NEW » si le commit est le même", async () => {
  const ancien = messageFactice("m1");
  const salon = salonFactice({ recents: [ancien] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1", connexionCommit: "abc123" });

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(ancien.supprime, true);
  assert.strictEqual(salon.envois.length, 1);
  assert.ok(!pied(salon.envois[0]).includes(MENTION_NOUVEAU), pied(salon.envois[0]));
  assert.strictEqual(ecritures[0].maj.$set.connexionMessageID, "nouveau-1");
});

test("commit changé depuis le démarrage précédent : « NEW » dans le footer", async () => {
  const ancien = messageFactice("m1");
  const salon = salonFactice({ recents: [ancien] });
  await publier(salon, { connexionMessageID: "m1", connexionCommit: "ancien999" }, "abc123");

  assert.ok(pied(salon.envois[0]).includes(MENTION_NOUVEAU), pied(salon.envois[0]));
  assert.ok(pied(salon.envois[0]).includes("Commit abc123"), pied(salon.envois[0]));
});

test("message enregistré plus ancien que les 100 derniers messages : il est retrouvé et retiré", async () => {
  const ancien = messageFactice("m1");
  const salon = salonFactice({ recents: [], connus: [ancien] });
  const { resultat } = await publier(salon, { connexionMessageID: "m1", connexionCommit: "abc123" });

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(ancien.supprime, true);
  assert.strictEqual(salon.envois.length, 1);
});

test("message enregistré supprimé à la main : les messages de connexion récents sont retirés", async () => {
  const recent = messageFactice("m2");
  const salon = salonFactice({ recents: [recent] });
  const { resultat } = await publier(salon, { connexionMessageID: "absent", connexionCommit: "abc123" });

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(recent.supprime, true);
  assert.strictEqual(salon.envois.length, 1);
});

test("anciens doublons : tous retirés, chacun une seule fois, puis un seul nouveau message", async () => {
  const m1 = messageFactice("m1");
  const m2 = messageFactice("m2");
  const m3 = messageFactice("m3");
  const salon = salonFactice({ recents: [m1, m2, m3] });
  await publier(salon, { connexionMessageID: "m1", connexionCommit: "abc123" });

  assert.deepStrictEqual([m1.suppressions, m2.suppressions, m3.suppressions], [1, 1, 1]);
  assert.strictEqual(salon.envois.length, 1);
});

test("messages d'un autre auteur ou d'un autre texte : ignorés, jamais retirés", async () => {
  const autreAuteur = messageFactice("m1", { auteur: ID_AUTRE });
  const autreTexte = messageFactice("m2", { texte: "Bonjour" });
  const salon = salonFactice({ recents: [autreAuteur, autreTexte] });
  const { resultat } = await publier(salon);

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(autreAuteur.suppressions, 0);
  assert.strictEqual(autreTexte.suppressions, 0);
  assert.strictEqual(salon.envois.length, 1);
});

test("suppression impossible : le nouveau message est tout de même envoyé et l'erreur est journalisée", async () => {
  erreursConsole.length = 0;
  const ancien = messageFactice("m1", { suppressionImpossible: true });
  const salon = salonFactice({ recents: [ancien] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1", connexionCommit: "abc123" });

  assert.strictEqual(resultat, "envoye");
  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(ecritures[0].maj.$set.connexionMessageID, "nouveau-1");
  assert.ok(erreursConsole.some((ligne) => ligne.includes("suppression de l'ancien message de connexion")), erreursConsole.join("\n"));
});

test("connexion coupée dans /setconfig : rien n'est envoyé, retiré ni enregistré", async () => {
  const message = messageFactice("m1");
  const salon = salonFactice({ recents: [message] });
  const { resultat, ecritures } = await publier(salon, { connexionMessageID: "m1", journauxDesactives: ["connexion"] });

  assert.strictEqual(resultat, "desactive");
  assert.strictEqual(salon.envois.length, 0);
  assert.strictEqual(message.suppressions, 0);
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
