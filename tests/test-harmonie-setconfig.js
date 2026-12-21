"use strict";
// Tests de l'harmonisation des écrans de /setconfig : même titre, même accroche, même ligne « Salon actuel »,
// un salon se règle par « Ajouter » ou « Modifier », et « Envoyer » ou « Réinitialiser » sont grisés quand ils ne servent à rien.
// Lancement : node tests/test-harmonie-setconfig.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et ServerConfig.findOne est remplacé par un faux pendant chaque test.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { ButtonStyle } = require("discord.js");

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
const dispatcher = require(path.join(RACINE, "Events", "interactionsetconfig.js"));
const ecran = require(path.join(RACINE, "utils", "ecranSetconfig.js"));
const { construireEcranBingo } = require(path.join(RACINE, "utils", "bingoEcran.js"));
const { ETAT_DB } = require(path.join(RACINE, "utils", "bingoReglages.js"));
const { vuePanneauBoutique } = require(path.join(RACINE, "utils", "boutiqueAdmin.js"));
const ServerRole = require(path.join(RACINE, "models", "serverRole.js"));

const COULEUR_SETCONFIG = 0xb3c7ff; // #b3c7ff
const COULEUR_ECONOMIE = 0xc9a227; // #c9a227 : Boutique et Falconix, même famille que la monnaie
const ID_SERVEUR = "100000000000000001";

// Écrans qui ont un salon : [option du menu, bouton du salon, bouton Réinitialiser, nom du salon réglé, configuration réglée].
const ECRANS_AVEC_SALON = [
  ["LOG", "LOG_BUTTON", "LOG_DESAC", "logs", { logChannelID: "1", logChannelName: "logs" }],
  ["TWITCH", "TWITCH_BUTTON", "TWITCH_DESAC", "alertes", { TwitchChannelName: "alertes", TwitchRoleName: "Streamer" }],
  ["REGLEMENT", "REGL_BUTTON", "REGL_DESAC", "regles", { reglementChannelName: "regles", roleReglementName: "Membre" }],
  ["SAVIEZVOUS", "SAVIEZVOUS_BUTTON", "SAVIEZVOUS_DESAC", "fun", { saviezVousChannelID: "1", saviezVousChannelName: "fun" }],
  ["MUSIQUE", "MUSIQUE_BUTTON", "MUSIQUE_DESAC", "musique", { musiqueChannelID: "1", musiqueChannelName: "musique" }],
  ["TICKET", "TICKET_BUTTON", "TICKET_DESAC", "tickets", { ticketChannelName: "tickets", ticketAdminRoleName: "Admin" }],
  ["SUGGESTION", "IDEE_BUTTON", "SUGG_DESAC", "idees", { suggestionsChannelName: "idees" }],
  ["IMPLICATION", "IMPLICATION_BUTTON", "IMPLICATION_DESAC", "bravo", { implicationsChannelName: "bravo" }],
  ["WELCOME", "WELCOME_BUTTON", "WELCOME_DESAC", "bienvenue", { welcomeChannelName: "bienvenue", roleWelcomeName: "Nouveau" }],
  ["DAILY", "DAILY_BUTTON", "DAILY_DESAC", "daily", { dailyChannelName: "daily" }],
];

// Écrans qui envoient un message dans leur salon : [option, bouton Envoyer].
const ECRANS_AVEC_ENVOI = [
  ["REGLEMENT", "REGL_PUSH", { reglementChannelName: "regles" }],
  ["SAVIEZVOUS", "SAVIEZVOUS_PUSH", { saviezVousChannelID: "1", saviezVousChannelName: "fun" }],
  ["MUSIQUE", "MUSIQUE_PUSH", { musiqueChannelID: "1", musiqueChannelName: "musique" }],
  ["TICKET", "TICKET_PUSH", { ticketChannelName: "tickets" }],
  ["DAILY", "DAILY_PUSH", { dailyChannelName: "daily" }],
];

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Remplace temporairement des méthodes (liste de [objet, méthode, faux]) le temps de la fonction.
async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Un clic sur une option de /setconfig : renvoie le message que le dispatcher enverrait à Discord.
async function ouvrirEcran(option, configuration) {
  const reponse = { message: null };
  const interaction = {
    isStringSelectMenu: () => true,
    customId: "setConfigCustomID",
    values: [option],
    guild: { id: ID_SERVEUR, channels: { cache: new Map() } },
    update: async (message) => {
      reponse.message = message;
    },
  };
  await avecFaux([[ServerConfig, "findOne", async () => configuration]], () => dispatcher.execute(interaction));
  return reponse.message;
}

// Le message en JSON, comme Discord le reçoit : l'embed, puis les rangées de composants.
function enJson(message) {
  const embedBrut = message.embeds[0];
  const embed = typeof embedBrut.toJSON === "function" ? embedBrut.toJSON() : embedBrut;
  const composants = message.components.map((rangee) => {
    const json = typeof rangee.toJSON === "function" ? rangee.toJSON() : rangee;
    return json.components;
  });
  return { embed, composants, boutons: composants.flat() };
}

function trouver(boutons, customId, nom) {
  const bouton = boutons.find((b) => b.custom_id === customId);
  assert.ok(bouton, `${nom} : bouton ${customId} introuvable`);
  return bouton;
}

function ligneSalon(embed) {
  return embed.description.split("\n").find((ligne) => ligne.includes("**𝐒alon actuel**"));
}

// Règles communes à tous les écrans de /setconfig.
function verifierEcran(nom, message, couleur = COULEUR_SETCONFIG) {
  const json = enJson(message);
  const { embed } = json;
  assert.match(embed.title, /^`丨𝐂onfiguration .+丨`$/, `${nom} : titre « ${embed.title} »`);
  assert.strictEqual(embed.color, couleur, `${nom} : couleur`);

  const lignes = embed.description.split("\n");
  assert.match(lignes[0], /^\S+丨\*\*.+\*\*$/, `${nom} : accroche « ${lignes[0]} »`);
  // Une ligne qui commence par des espaces devient une liste imbriquée dans Discord.
  for (const ligne of lignes) assert.ok(!/^\s/.test(ligne), `${nom} : ligne indentée « ${ligne} »`);
  for (const ligne of lignes.filter((l) => l.includes("**𝐒alon actuel**"))) {
    assert.match(ligne, /^📌 \*\*𝐒alon actuel\*\* : `.+`$/, `${nom} : ligne salon « ${ligne} »`);
  }
  // Un salon par fonction : on dit « Salon » au singulier sur les boutons.
  for (const bouton of json.boutons) {
    if (bouton.label) assert.ok(!/alons\b/.test(bouton.label), `${nom} : libellé au pluriel « ${bouton.label} »`);
  }
  return json;
}

test("aides : une ligne d'état affiche « 𝐍on défini » quand rien n'est réglé", () => {
  assert.strictEqual(ecran.ligneStatut("📌", "𝐒alon actuel", "logs"), "📌 **𝐒alon actuel** : `logs`");
  assert.strictEqual(ecran.ligneStatut("📌", "𝐒alon actuel", null), "📌 **𝐒alon actuel** : `𝐍on défini`");
  assert.strictEqual(ecran.ligneStatut("📌", "𝐒alon actuel", ecran.NON_DEFINI), "📌 **𝐒alon actuel** : `𝐍on défini`");
  assert.strictEqual(ecran.estDefini(ecran.NON_DEFINI), false, "le texte « 𝐍on défini » n'est pas une valeur");
  assert.strictEqual(ecran.estDefini(""), false);
  assert.strictEqual(ecran.estDefini("logs"), true);
});

test("aides : boutons salon, Envoyer et Réinitialiser", () => {
  const ajouter = ecran.boutonSalon("X", false).toJSON();
  const modifier = ecran.boutonSalon("X", true).toJSON();
  assert.strictEqual(ajouter.label, "𝐀jouter 𝐒alon");
  assert.strictEqual(ajouter.style, ButtonStyle.Success);
  assert.strictEqual(modifier.label, "𝐌odifier 𝐒alon");
  assert.strictEqual(modifier.style, ButtonStyle.Primary);
  assert.strictEqual(ecran.boutonEnvoyer("E", false).toJSON().disabled, true, "Envoyer est grisé sans salon");
  assert.strictEqual(ecran.boutonEnvoyer("E", true).toJSON().disabled, false);
  assert.strictEqual(ecran.boutonReinitialiser("R", true).toJSON().disabled, true);
  assert.strictEqual(ecran.boutonReinitialiser("R", false).toJSON().disabled, false);
  assert.strictEqual(ecran.boutonReinitialiser("R", false).toJSON().style, ButtonStyle.Danger);
});

test("écrans à salon, vides : « Ajouter un salon », « Réinitialiser » grisé, « Salon actuel » sur « 𝐍on défini »", async () => {
  for (const [option, idSalon, idReset] of ECRANS_AVEC_SALON) {
    const json = verifierEcran(`${option} vide`, await ouvrirEcran(option, {}));
    assert.strictEqual(trouver(json.boutons, idSalon, option).label, "𝐀jouter 𝐒alon", `${option} vide : bouton salon`);
    assert.strictEqual(trouver(json.boutons, idSalon, option).style, ButtonStyle.Success, `${option} vide : style du bouton salon`);
    assert.strictEqual(Boolean(trouver(json.boutons, idReset, option).disabled), true, `${option} vide : Réinitialiser grisé`);
    assert.ok(ligneSalon(json.embed).endsWith("`𝐍on défini`"), `${option} vide : « ${ligneSalon(json.embed)} »`);
  }
});

test("écrans à salon, réglés : « Modifier le salon », « Réinitialiser » actif, nom du salon affiché", async () => {
  for (const [option, idSalon, idReset, nomSalon, configuration] of ECRANS_AVEC_SALON) {
    const json = verifierEcran(`${option} réglé`, await ouvrirEcran(option, configuration));
    assert.strictEqual(trouver(json.boutons, idSalon, option).label, "𝐌odifier 𝐒alon", `${option} réglé : bouton salon`);
    assert.strictEqual(trouver(json.boutons, idSalon, option).style, ButtonStyle.Primary, `${option} réglé : style du bouton salon`);
    assert.strictEqual(Boolean(trouver(json.boutons, idReset, option).disabled), false, `${option} réglé : Réinitialiser actif`);
    assert.ok(ligneSalon(json.embed).endsWith(`\`${nomSalon}\``), `${option} réglé : « ${ligneSalon(json.embed)} »`);
  }
});

test("« 𝐍on défini » laissé en base par une réinitialisation ne compte pas comme un salon réglé", async () => {
  const json = verifierEcran("Réglement avec sentinelle", await ouvrirEcran("REGLEMENT", {
    reglementChannelName: ecran.NON_DEFINI,
    roleReglementName: ecran.NON_DEFINI,
  }));
  assert.strictEqual(trouver(json.boutons, "REGL_BUTTON", "REGLEMENT").label, "𝐀jouter 𝐒alon");
  assert.strictEqual(Boolean(trouver(json.boutons, "REGL_PUSH", "REGLEMENT").disabled), true);
  assert.strictEqual(Boolean(trouver(json.boutons, "REGL_DESAC", "REGLEMENT").disabled), true);
});

test("écrans avec « Envoyer » : grisé sans salon, actif avec un salon", async () => {
  for (const [option, idEnvoi, configuration] of ECRANS_AVEC_ENVOI) {
    const vide = verifierEcran(`${option} envoi vide`, await ouvrirEcran(option, {}));
    assert.strictEqual(trouver(vide.boutons, idEnvoi, option).label, "𝐄nvoyer", `${option} : libellé Envoyer`);
    assert.strictEqual(Boolean(trouver(vide.boutons, idEnvoi, option).disabled), true, `${option} vide : Envoyer grisé`);
    const regle = verifierEcran(`${option} envoi réglé`, await ouvrirEcran(option, configuration));
    assert.strictEqual(Boolean(trouver(regle.boutons, idEnvoi, option).disabled), false, `${option} réglé : Envoyer actif`);
    assert.strictEqual(trouver(regle.boutons, idEnvoi, option).style, ButtonStyle.Success, `${option} : Envoyer en vert`);
  }
});

test("Rôles niveaux : « Réinitialiser » grisé sans niveau configuré, « Liste » toujours accessible", async () => {
  const json = verifierEcran("ROLES", await avecFaux([[ServerRole, "findOne", () => ({ lean: async () => null })]], () => ouvrirEcran("ROLES", {})));
  assert.strictEqual(Boolean(trouver(json.boutons, "ROLES_DESAC", "ROLES").disabled), true, "rien à réinitialiser : bouton grisé");
  assert.ok(json.boutons.some((b) => b.custom_id === "ROLE_LISTE"), "la liste des prestiges reste accessible");
  assert.ok(json.embed.description.includes("📊 **𝐍iveaux configurés** : `0`"), "compteur à zéro");
  assert.ok(!json.embed.description.includes("pour ajuster"), "la phrase ne parle plus d'un bouton absent");
});

test("Falconix et Boutique gardent la couleur or de l'économie ; les autres écrans sont en bleu", async () => {
  verifierEcran("FALCONIX", await ouvrirEcran("FALCONIX", {}), COULEUR_ECONOMIE);
  const boutique = verifierEcran("BOUTIQUE", vuePanneauBoutique({ titre: null, imageURL: null, articles: [], personnalisee: true }, { note: null }), COULEUR_ECONOMIE);
  assert.ok(boutique.embed.description.includes("📦 **𝐀rticles** : `0 sur"), "compteur d'articles au format « N sur M »");
});

test("Bingo : salon au singulier, Réinitialiser et Lancer grisés sans salon", () => {
  const vide = verifierEcran("BINGO vide", construireEcranBingo({ serverConfig: {}, bingoDoc: null }));
  assert.strictEqual(trouver(vide.boutons, "BINGO_BUTTON", "BINGO").label, "𝐀jouter 𝐒alon");
  assert.strictEqual(Boolean(trouver(vide.boutons, "BINGO_DESAC", "BINGO").disabled), true);
  assert.strictEqual(Boolean(trouver(vide.boutons, "BINGO_LANCER", "BINGO").disabled), true);
  assert.ok(ligneSalon(vide.embed).endsWith("`𝐍on défini`"));

  const regle = verifierEcran("BINGO réglé", construireEcranBingo({
    serverConfig: {},
    bingoDoc: { etat: ETAT_DB.ACTIF, bingoChannelName: "bingo" },
  }));
  assert.strictEqual(trouver(regle.boutons, "BINGO_BUTTON", "BINGO").label, "𝐌odifier 𝐒alon");
  assert.strictEqual(Boolean(trouver(regle.boutons, "BINGO_DESAC", "BINGO").disabled), false);
  assert.strictEqual(Boolean(trouver(regle.boutons, "BINGO_LANCER", "BINGO").disabled), false);
  assert.ok(ligneSalon(regle.embed).endsWith("`bingo`"));
});

test("source : aucune ligne de description ne commence par des espaces dans les écrans harmonisés", () => {
  for (const fichier of ["utils/ecranSetconfig.js", "utils/bingoEcran.js", "Events/interactionsetconfig.js"]) {
    fs.readFileSync(path.join(RACINE, fichier), "utf8").split("\n").forEach((ligne, index) => {
      assert.ok(!/^[ \t]+(?:- \*\*|[^\x00-\x7F])/.test(ligne), `${fichier}, ligne ${index + 1} : « ${ligne.trim()} »`);
    });
  }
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
