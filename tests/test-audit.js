"use strict";
// Tests du journal d'audit : suppressions, modifications, bannissements et débannissements publiés dans le salon des logs.
// Lancement : node tests/test-audit.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et ServerConfig.findOne est remplacé par un faux pendant chaque test.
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
const audit = require(path.join(RACINE, "utils", "audit.js"));
const evenementSuppression = require(path.join(RACINE, "Events", "messageDelete.js"));
const evenementModification = require(path.join(RACINE, "Events", "messageUpdate.js"));
const evenementBannissement = require(path.join(RACINE, "Events", "guildBanAdd.js"));
const evenementDebannissement = require(path.join(RACINE, "Events", "guildBanRemove.js"));

const ID_SERVEUR = "100000000000000001";
const ID_LOGS = "100000000000000040";
const ID_BOT = "100000000000000030";
const ID_MODERATEUR = "100000000000000010";
const ID_MEMBRE = "100000000000000020";
const AVATAR = "https://cdn.discordapp.com/embed/avatars/0.png";

function utilisateur(id, nom, bot = false) {
  return { id, username: nom, tag: `${nom}#0001`, bot, displayAvatarURL: () => AVATAR };
}
const botUtilisateur = utilisateur(ID_BOT, "bot", true);
const bot = { user: botUtilisateur };

// Serveur avec un salon de logs. Le journal d'audit renvoie l'entrée donnée, ou échoue si auditEchoue est vrai.
function serveurFactice({ entreeAudit = null, auditEchoue = false, raisonListeBans = null } = {}) {
  const salon = { id: ID_LOGS, envois: [], send: async (payload) => { salon.envois.push(payload); return payload; } };
  const serveur = {
    id: ID_SERVEUR,
    channels: { cache: new Map([[ID_LOGS, salon]]) },
    fetchAuditLogs: async () => {
      if (auditEchoue) throw new Error("Missing Access");
      return { entries: { first: () => entreeAudit } };
    },
    bans: { fetch: async () => ({ reason: raisonListeBans }) },
  };
  return { serveur, salon };
}

// Une entrée du journal d'audit : qui a agi, sur qui, et il y a combien de temps.
function entreeAudit(executeur, cibleId, ilYa = 0) {
  return { executor: executeur, target: { id: cibleId }, createdTimestamp: Date.now() - ilYa };
}

// Un message : auteur, salon et contenu. Les pièces jointes sont une liste de { name }.
function message({ serveur, auteur = utilisateur(ID_MEMBRE, "membre"), content = "Bonjour", pieces = [] }) {
  return {
    guild: serveur,
    author: auteur,
    channelId: "100000000000000050",
    content,
    attachments: new Map(pieces.map((piece, i) => [String(i), piece])),
    url: "https://discord.com/channels/100000000000000001/100000000000000050/100000000000000060",
  };
}

// Les champs d'un envoi, sous forme { nom: valeur }.
function champs(envoi) {
  return Object.fromEntries(envoi.embeds[0].data.fields.map((champ) => [champ.name, champ.value]));
}

// Remplace ServerConfig.findOne le temps d'une fonction : le salon des logs est configuré.
async function avecLogs(fonction) {
  const original = ServerConfig.findOne;
  ServerConfig.findOne = async () => ({ logChannelID: ID_LOGS });
  try {
    return await fonction();
  } finally {
    ServerConfig.findOne = original;
  }
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("suppression : le texte, l'auteur et le salon partent dans le journal", async () => {
  const { serveur, salon } = serveurFactice();
  await avecLogs(() => audit.journaliserSuppression(message({ serveur, content: "Un message effacé" })));
  assert.strictEqual(salon.envois.length, 1);
  const valeurs = champs(salon.envois[0]);
  assert.strictEqual(valeurs["Contenu"], "Un message effacé");
  assert.strictEqual(valeurs["Auteur"], `<@${ID_MEMBRE}>`);
  assert.strictEqual(valeurs["Salon"], "<#100000000000000050>");
  assert.match(salon.envois[0].embeds[0].data.title, /supprimé/);
});

test("suppression : les messages des bots, vides et sans pièce ne sont pas journalisés", async () => {
  const { serveur, salon } = serveurFactice();
  const resultats = await avecLogs(async () => [
    await audit.journaliserSuppression(message({ serveur, auteur: botUtilisateur, content: "Message du bot" })),
    await audit.journaliserSuppression(message({ serveur, content: "" })),
    await audit.journaliserSuppression(message({ serveur, content: "   " })),
  ]);
  assert.deepStrictEqual(resultats, [false, false, false]);
  assert.strictEqual(salon.envois.length, 0);
});

test("suppression : une pièce jointe seule est nommée dans le journal", async () => {
  const { serveur, salon } = serveurFactice();
  await avecLogs(() => audit.journaliserSuppression(message({ serveur, content: "", pieces: [{ name: "photo.png" }] })));
  const valeurs = champs(salon.envois[0]);
  assert.strictEqual(valeurs["Contenu"], "Pas de texte.");
  assert.strictEqual(valeurs["Pièces jointes"], "photo.png");
});

test("suppression : un long texte est tronqué à la taille d'un champ d'embed", async () => {
  const { serveur, salon } = serveurFactice();
  await avecLogs(() => audit.journaliserSuppression(message({ serveur, content: "x".repeat(3000) })));
  const contenu = champs(salon.envois[0])["Contenu"];
  assert.ok(contenu.length <= 1024);
  assert.ok(contenu.endsWith("…"));
});

test("modification : l'ancien et le nouveau texte, avec un lien vers le message", async () => {
  const { serveur, salon } = serveurFactice();
  const ancien = message({ serveur, content: "Ancien texte" });
  const nouveau = message({ serveur, content: "Nouveau texte" });
  await avecLogs(() => audit.journaliserModification(ancien, nouveau));
  const valeurs = champs(salon.envois[0]);
  assert.strictEqual(valeurs["Avant"], "Ancien texte");
  assert.strictEqual(valeurs["Après"], "Nouveau texte");
  assert.match(valeurs["Message"], /\]\(https:\/\/discord\.com\/channels\//);
});

test("modification : contenu inchangé (aperçu de lien) ou inconnu (non mis en cache) : rien d'envoyé", async () => {
  const { serveur, salon } = serveurFactice();
  const resultats = await avecLogs(async () => [
    await audit.journaliserModification(message({ serveur, content: "Même" }), message({ serveur, content: "Même" })),
    await audit.journaliserModification({ ...message({ serveur }), content: undefined }, message({ serveur, content: "Nouveau" })),
  ]);
  assert.deepStrictEqual(resultats, [false, false]);
  assert.strictEqual(salon.envois.length, 0);
});

test("modification : un message de bot n'est pas journalisé", async () => {
  const { serveur, salon } = serveurFactice();
  const resultat = await avecLogs(() => audit.journaliserModification(
    message({ serveur, auteur: botUtilisateur, content: "Avant" }),
    message({ serveur, auteur: botUtilisateur, content: "Après" })
  ));
  assert.strictEqual(resultat, false);
  assert.strictEqual(salon.envois.length, 0);
});

test("bannissement fait par un modérateur : son nom et la raison du bannissement", async () => {
  const modo = utilisateur(ID_MODERATEUR, "modo");
  const { serveur, salon } = serveurFactice({ entreeAudit: entreeAudit(modo, ID_MEMBRE) });
  const ban = { guild: serveur, user: utilisateur(ID_MEMBRE, "membre"), reason: "Spam" };
  await avecLogs(() => audit.journaliserBannissement(ban, bot));
  const valeurs = champs(salon.envois[0]);
  assert.strictEqual(valeurs["Modérateur"], `<@${ID_MODERATEUR}>`);
  assert.strictEqual(valeurs["Raison"], "Spam");
  assert.match(salon.envois[0].embeds[0].data.title, /annissement/);
});

test("bannissement fait par le bot (sanction) : déjà journalisé, rien de plus", async () => {
  const { serveur, salon } = serveurFactice({ entreeAudit: entreeAudit(botUtilisateur, ID_MEMBRE) });
  const ban = { guild: serveur, user: utilisateur(ID_MEMBRE, "membre"), reason: "Spam" };
  const resultat = await avecLogs(() => audit.journaliserBannissement(ban, bot));
  assert.strictEqual(resultat, false);
  assert.strictEqual(salon.envois.length, 0);
});

test("bannissement sans accès au journal d'audit : modérateur inconnu, raison lue dans la liste des bannis", async () => {
  const { serveur, salon } = serveurFactice({ auditEchoue: true, raisonListeBans: "Raison de la liste" });
  const ban = { guild: serveur, user: utilisateur(ID_MEMBRE, "membre"), reason: null };
  await avecLogs(() => audit.journaliserBannissement(ban, bot));
  const valeurs = champs(salon.envois[0]);
  assert.strictEqual(valeurs["Modérateur"], "Inconnu");
  assert.strictEqual(valeurs["Raison"], "Raison de la liste");
});

test("bannissement : une entrée d'audit trop ancienne n'est pas attribuée", async () => {
  const { serveur, salon } = serveurFactice({ entreeAudit: entreeAudit(utilisateur(ID_MODERATEUR, "modo"), ID_MEMBRE, 60000) });
  const ban = { guild: serveur, user: utilisateur(ID_MEMBRE, "membre"), reason: "Spam" };
  await avecLogs(() => audit.journaliserBannissement(ban, bot));
  assert.strictEqual(champs(salon.envois[0])["Modérateur"], "Inconnu");
});

test("débannissement : attribué à son modérateur", async () => {
  const { serveur, salon } = serveurFactice({ entreeAudit: entreeAudit(utilisateur(ID_MODERATEUR, "modo"), ID_MEMBRE) });
  const ban = { guild: serveur, user: utilisateur(ID_MEMBRE, "membre"), reason: null };
  await avecLogs(() => audit.journaliserDebannissement(ban, bot));
  assert.strictEqual(champs(salon.envois[0])["Modérateur"], `<@${ID_MODERATEUR}>`);
  assert.match(salon.envois[0].embeds[0].data.title, /ébannissement/);
});

test("les fichiers de Events/ sont branchés sur les bons événements Discord", async () => {
  assert.strictEqual(evenementSuppression.name, "messageDelete");
  assert.strictEqual(evenementModification.name, "messageUpdate");
  assert.strictEqual(evenementBannissement.name, "guildBanAdd");
  assert.strictEqual(evenementDebannissement.name, "guildBanRemove");
  // Un message de bot passé par l'événement ne produit rien, et l'événement ne lève pas d'erreur.
  const { serveur } = serveurFactice();
  assert.strictEqual(await avecLogs(() => evenementSuppression.execute(message({ serveur, auteur: botUtilisateur }))), false);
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
