"use strict";
// Tests des sanctions et du casier : menu, fenêtre, droits, hiérarchie, casier et journal.
// Lancement : node tests/test-moderation-actions.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles ainsi que muteMember de l'automod sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { MessageFlags, PermissionFlagsBits } = require("discord.js");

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

const Warning = require(path.join(RACINE, "models", "warns.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const automod = require(path.join(RACINE, "automod.js"));
const sanctions = require(path.join(RACINE, "interactions", "sanctions.js"));
const commandeSanction = require(path.join(RACINE, "commands", "modération", "sanction.js"));
const commandeAvertissements = require(path.join(RACINE, "commands", "modération", "avertissements.js"));
const commandeRetrait = require(path.join(RACINE, "commands", "modération", "retirer-avertissement.js"));

const ID_SERVEUR = "100000000000000001";
const ID_PROPRIETAIRE = "100000000000000099";
const ID_BOT = "100000000000000030";
const ID_SALON_LOGS = "100000000000000040";
const ID_CIBLE = "100000000000000020";
const ID_MODERATEUR = "100000000000000010";
const TOUS_LES_DROITS = [PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.BanMembers];

// Un membre : ses appels (timeout, kick, ban) et ses messages privés sont notés.
function membreFactice({ id, nom, positionRole = 5, moderable = true, expulsable = true, bannable = true }) {
  const appels = [];
  const messagesPrives = [];
  return {
    id,
    user: { id, username: nom, tag: `${nom}#0001`, send: async (contenu) => { messagesPrives.push(contenu); return contenu; } },
    roles: { highest: { position: positionRole } },
    moderatable: moderable,
    kickable: expulsable,
    bannable,
    timeout: async (ms, raison) => { appels.push(["timeout", ms, raison]); },
    kick: async (raison) => { appels.push(["kick", raison]); },
    ban: async (options) => { appels.push(["ban", options]); },
    appels,
    messagesPrives,
  };
}

const utilisateurModerateur = { id: ID_MODERATEUR, username: "modo", tag: "modo#0001", displayAvatarURL: () => "https://cdn.discordapp.com/embed/avatars/0.png" };
const utilisateurCible = { id: ID_CIBLE, username: "cible", tag: "cible#0001", displayAvatarURL: () => "https://cdn.discordapp.com/embed/avatars/0.png" };

// Un serveur avec son salon de logs. Un membre absent de la liste lève une erreur, comme Discord.
function serveurFactice(membres) {
  const salonLogs = { id: ID_SALON_LOGS, envois: [], send: async (payload) => { salonLogs.envois.push(payload); return payload; } };
  const serveur = {
    id: ID_SERVEUR,
    name: "Serveur test",
    ownerId: ID_PROPRIETAIRE,
    channels: { cache: new Map([[ID_SALON_LOGS, salonLogs]]) },
    members: {
      fetch: async (id) => {
        const membre = membres.find((m) => m.id === id);
        if (!membre) throw new Error("Unknown Member");
        return membre;
      },
    },
  };
  return { serveur, salonLogs };
}

// Un modérateur (rang 10) et une cible, par défaut au rang 5. Passer null simule un membre parti.
function scenarioSanction(cible = membreFactice({ id: ID_CIBLE, nom: "cible", positionRole: 5 })) {
  const moderateur = membreFactice({ id: ID_MODERATEUR, nom: "modo", positionRole: 10 });
  const { serveur, salonLogs } = serveurFactice(cible ? [moderateur, cible] : [moderateur]);
  return { cible, serveur, salonLogs };
}

// Fausse interaction : les réponses (reply, deferReply, editReply, followUp, showModal) sont notées dans reponses.
function interactionFactice({ customId = "", values = [], champs = {}, options = {}, droits = [], serveur }) {
  const reponses = [];
  const noter = (genre) => async (contenu) => { reponses.push({ genre, contenu }); return contenu; };
  const interaction = {
    customId,
    values,
    reponses,
    user: utilisateurModerateur,
    guild: serveur,
    client: { user: { id: ID_BOT } },
    memberPermissions: {
      has: (droit) => droits.includes(droit),
      any: (noms) => noms.some((nom) => droits.includes(PermissionFlagsBits[nom])),
    },
    fields: { getTextInputValue: (identifiant) => champs[identifiant] ?? "" },
    options: {
      getUser: () => options.membre ?? null,
      getInteger: () => options.nombre ?? null,
    },
    reply: noter("reply"),
    editReply: noter("editReply"),
    followUp: noter("followUp"),
    showModal: noter("showModal"),
    deferred: false,
    replied: false,
  };
  interaction.deferReply = async (contenu) => {
    interaction.deferred = true;
    reponses.push({ genre: "deferReply", contenu });
    return contenu;
  };
  return interaction;
}

// Le texte d'une réponse, qu'il soit une chaîne ou un objet { content }.
function texteDe(reponse) {
  return typeof reponse.contenu === "string" ? reponse.contenu : (reponse.contenu.content ?? "");
}

function derniereReponse(interaction) {
  return interaction.reponses[interaction.reponses.length - 1];
}

// Remplace des méthodes le temps d'une fonction, puis les restaure, même en cas d'échec.
async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("/sanction sans droit de sanction : refus, aucun menu", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({ options: { membre: utilisateurCible }, droits: [], serveur });
  await commandeSanction.execute(interaction);
  assert.strictEqual(interaction.reponses.length, 1);
  assert.match(texteDe(derniereReponse(interaction)), /pas le droit/);
  assert.strictEqual(derniereReponse(interaction).contenu.components, undefined);
});

test("/sanction : menu éphémère avec les sept sanctions, lié au membre visé", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({ options: { membre: utilisateurCible }, droits: TOUS_LES_DROITS, serveur });
  await commandeSanction.execute(interaction);
  const reponse = derniereReponse(interaction);
  assert.strictEqual(reponse.genre, "reply");
  assert.strictEqual(reponse.contenu.flags, MessageFlags.Ephemeral);
  const menu = reponse.contenu.components[0].components[0].toJSON();
  assert.strictEqual(menu.custom_id, `SANCTION_TYPE_${ID_CIBLE}`);
  assert.strictEqual(menu.options.length, 7);
});

test("choix d'un bannissement sans le droit de bannir : refus, pas de fenêtre", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_TYPE_${ID_CIBLE}`,
    values: ["bannissement"],
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  await sanctions.choisirSanction(interaction);
  assert.strictEqual(derniereReponse(interaction).genre, "reply");
  assert.match(texteDe(derniereReponse(interaction)), /pas le droit/);
});

test("choix d'un timeout avec le droit : fenêtre portant la sanction et le membre", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_TYPE_${ID_CIBLE}`,
    values: ["timeout60"],
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  await sanctions.choisirSanction(interaction);
  assert.strictEqual(derniereReponse(interaction).genre, "showModal");
  assert.strictEqual(derniereReponse(interaction).contenu.toJSON().custom_id, `SANCTION_RAISON_timeout60_${ID_CIBLE}`);
});

test("timeout 1 h : timeout posé avec la raison, casier et journal renseignés", async () => {
  const { cible, serveur, salonLogs } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_timeout60_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "  Spam répété  " },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  const ecritures = [];
  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
    [Warning, "findOneAndUpdate", async (filtre, modification) => { ecritures.push(modification); return {}; }],
  ], () => sanctions.appliquerSanction(interaction));
  assert.deepStrictEqual(cible.appels, [["timeout", 3600000, "Spam répété"]]);
  const entree = ecritures[0].$push.historique.$each[0];
  assert.strictEqual(entree.type, "timeout");
  assert.strictEqual(entree.detail, "1 heure");
  assert.strictEqual(entree.raison, "Spam répété");
  assert.strictEqual(entree.auteurNom, "modo");
  assert.match(cible.messagesPrives[0].content, /Timeout de 1 heure/);
  assert.strictEqual(salonLogs.envois.length, 1);
  assert.deepStrictEqual(interaction.reponses.map((r) => r.genre), ["deferReply", "editReply"]);
  assert.match(texteDe(derniereReponse(interaction)), /appliquée/);
});

test("avertissement au 3e : le membre est mis en sourdine et le total est journalisé", async () => {
  const { cible, serveur, salonLogs } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_avertissement_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "Insulte" },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  const mutes = [];
  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
    [Warning, "findOneAndUpdate", async () => ({ warnings: 3 })],
    [automod, "muteMember", async (membre, casier) => { mutes.push([membre.id, casier.warnings]); }],
  ], () => sanctions.appliquerSanction(interaction));
  assert.deepStrictEqual(mutes, [[ID_CIBLE, 3]]);
  assert.deepStrictEqual(cible.appels, []);
  const detail = salonLogs.envois[0].embeds[0].data.fields.find((champ) => champ.name === "Détail").value;
  assert.match(detail, /Total : 3 avertissements/);
});

test("avertissement sous le seuil : pas de sourdine, message privé envoyé", async () => {
  const { cible, serveur } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_avertissement_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "Insulte" },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  const mutes = [];
  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
    [Warning, "findOneAndUpdate", async () => ({ warnings: 2 })],
    [automod, "muteMember", async (membre) => { mutes.push(membre.id); }],
  ], () => sanctions.appliquerSanction(interaction));
  assert.deepStrictEqual(mutes, []);
  assert.match(cible.messagesPrives[0].content, /Avertissement/);
});

test("rôle égal au mien : refus, rien n'est écrit ni appliqué", async () => {
  const cible = membreFactice({ id: ID_CIBLE, nom: "cible", positionRole: 10 });
  const { serveur } = scenarioSanction(cible);
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_timeout10_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "x" },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  let ecritures = 0;
  await avecFaux([[Warning, "findOneAndUpdate", async () => { ecritures += 1; return {}; }]], () => sanctions.appliquerSanction(interaction));
  assert.match(texteDe(derniereReponse(interaction)), /rôle égal ou supérieur/);
  assert.deepStrictEqual(cible.appels, []);
  assert.strictEqual(ecritures, 0);
});

test("bannissement impossible pour le bot : refus, aucun bannissement", async () => {
  const cible = membreFactice({ id: ID_CIBLE, nom: "cible", positionRole: 5, bannable: false });
  const { serveur } = scenarioSanction(cible);
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_bannissement_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "x" },
    droits: TOUS_LES_DROITS,
    serveur,
  });
  await sanctions.appliquerSanction(interaction);
  assert.match(texteDe(derniereReponse(interaction)), /bannir/);
  assert.deepStrictEqual(cible.appels, []);
});

test("expulsion : kick avec la raison, entrée au casier et journal", async () => {
  const { cible, serveur, salonLogs } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_expulsion_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "Hors sujet" },
    droits: [PermissionFlagsBits.KickMembers],
    serveur,
  });
  const ecritures = [];
  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
    [Warning, "findOneAndUpdate", async (filtre, modification) => { ecritures.push(modification); return {}; }],
  ], () => sanctions.appliquerSanction(interaction));
  assert.deepStrictEqual(cible.appels, [["kick", "Hors sujet"]]);
  assert.strictEqual(ecritures[0].$push.historique.$each[0].type, "expulsion");
  assert.strictEqual(salonLogs.envois.length, 1);
});

test("bannissement : ban avec la raison, sans suppression de messages", async () => {
  const { cible, serveur } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_bannissement_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "Récidive" },
    droits: TOUS_LES_DROITS,
    serveur,
  });
  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
    [Warning, "findOneAndUpdate", async () => ({})],
  ], () => sanctions.appliquerSanction(interaction));
  assert.deepStrictEqual(cible.appels, [["ban", { reason: "Récidive", deleteMessageSeconds: 0 }]]);
});

test("sanction sur un membre parti : message clair, rien n'est appliqué", async () => {
  const { serveur } = scenarioSanction(null);
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_timeout60_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "x" },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  await sanctions.appliquerSanction(interaction);
  assert.match(texteDe(derniereReponse(interaction)), /introuvable/);
});

test("soumission sans le droit requis au moment de valider : refus", async () => {
  const { cible, serveur } = scenarioSanction();
  const interaction = interactionFactice({
    customId: `SANCTION_RAISON_timeout60_${ID_CIBLE}`,
    champs: { SANCTION_RAISON_CHAMP: "x" },
    droits: [],
    serveur,
  });
  await sanctions.appliquerSanction(interaction);
  assert.match(texteDe(derniereReponse(interaction)), /pas le droit/);
  assert.deepStrictEqual(cible.appels, []);
});

test("/avertissements : compteur, mute et dernières sanctions dans un message éphémère", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({ options: { membre: utilisateurCible }, droits: [PermissionFlagsBits.ModerateMembers], serveur });
  const casier = {
    warnings: 2,
    muteEnd: new Date(Date.now() + 86400000),
    historique: [{ type: "avertissement", detail: "", raison: "Insulte", auteurNom: "modo", date: new Date() }],
  };
  await avecFaux([[Warning, "findOne", async () => casier]], () => commandeAvertissements.execute(interaction));
  const reponse = derniereReponse(interaction);
  assert.strictEqual(reponse.contenu.flags, MessageFlags.Ephemeral);
  const champs = Object.fromEntries(reponse.contenu.embeds[0].data.fields.map((champ) => [champ.name, champ.value]));
  assert.strictEqual(champs["Avertissements"], "2");
  assert.match(champs["Mute"], /^Jusqu'au <t:\d+:f>$/);
  assert.match(champs["Dernières sanctions"], /Insulte \(par modo\)/);
});

test("/avertissements sans droit de modération : refus, casier non lu", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({ options: { membre: utilisateurCible }, droits: [], serveur });
  await avecFaux([[Warning, "findOne", async () => { throw new Error("ne doit pas être lu"); }]], () => commandeAvertissements.execute(interaction));
  assert.match(texteDe(derniereReponse(interaction)), /pas le droit/);
});

test("/retirer-avertissement : retire au plus les avertissements présents, sans passer sous zéro", async () => {
  const { serveur, salonLogs } = scenarioSanction();
  const interaction = interactionFactice({
    options: { membre: utilisateurCible, nombre: 5 },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  const miseAJour = [];
  await avecFaux([
    [Warning, "findOne", async () => ({ _id: "casier1", warnings: 2 })],
    [Warning, "updateOne", async (filtre, modification) => { miseAJour.push(modification); return {}; }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
  ], () => commandeRetrait.execute(interaction));
  assert.strictEqual(miseAJour[0].$inc.warnings, -2);
  assert.match(texteDe(derniereReponse(interaction)), /de 2 avertissement\(s\)/);
  assert.match(texteDe(derniereReponse(interaction)), /en reste 0/);
  assert.strictEqual(salonLogs.envois.length, 1);
});

test("/retirer-avertissement : membre sans avertissement, rien n'est écrit", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({ options: { membre: utilisateurCible }, droits: [PermissionFlagsBits.ModerateMembers], serveur });
  let ecritures = 0;
  await avecFaux([
    [Warning, "findOne", async () => ({ _id: "casier1", warnings: 0 })],
    [Warning, "updateOne", async () => { ecritures += 1; return {}; }],
  ], () => commandeRetrait.execute(interaction));
  assert.match(texteDe(derniereReponse(interaction)), /aucun avertissement/);
  assert.strictEqual(ecritures, 0);
});

test("/retirer-avertissement : nombre hors limites refusé sans toucher au casier", async () => {
  const { serveur } = scenarioSanction();
  const interaction = interactionFactice({
    options: { membre: utilisateurCible, nombre: 11 },
    droits: [PermissionFlagsBits.ModerateMembers],
    serveur,
  });
  await avecFaux([[Warning, "findOne", async () => { throw new Error("ne doit pas être lu"); }]], () => commandeRetrait.execute(interaction));
  assert.match(texteDe(derniereReponse(interaction)), /entre 1 et 10/);
});

test("automod : un message interdit ajoute un avertissement tracé au casier, en une écriture", async () => {
  const ecritures = [];
  const casier = await avecFaux([[Warning, "findOneAndUpdate", async (filtre, modification) => {
    ecritures.push({ filtre, modification });
    return { warnings: 1 };
  }]], () => automod.handleWarning({ id: ID_CIBLE, username: "cible" }, { id: ID_SERVEUR, name: "Serveur test" }));
  assert.strictEqual(casier.warnings, 1);
  assert.deepStrictEqual(ecritures[0].filtre, { userId: ID_CIBLE, guildId: ID_SERVEUR });
  assert.strictEqual(ecritures[0].modification.$inc.warnings, 1);
  assert.strictEqual(ecritures[0].modification.$push.historique.$each[0].type, "automod");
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
