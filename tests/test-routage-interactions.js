"use strict";
// Tests du routage des interactions après le découpage de Events/interactionCreate.js : chaque bouton ou menu arrive
// à la bonne fonction (bingo, suggestions, recherche, tickets, Twitch), avec les bons arguments. Les identifiants SUGG_
// suivent le bon chemin : SUGG_DESAC n'est pas avalé par gererActionSuggestion.
// Lancement : node tests/test-routage-interactions.js (depuis la racine du dépôt).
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

// Espions : les vraies actions ne tournent pas. On note quelle fonction a été appelée, et avec quels arguments.
const appels = [];
let derniersArguments = [];
const signalements = [];
function espionner(module, nom) {
  module[nom] = async (...args) => {
    appels.push(nom);
    derniersArguments = args;
  };
}

const suggestions = require(path.join(RACINE, "interactions", "suggestions.js"));
const bingo = require(path.join(RACINE, "interactions", "bingo.js"));
const recherche = require(path.join(RACINE, "interactions", "recherche.js"));
const tickets = require(path.join(RACINE, "interactions", "tickets.js"));
const twitch = require(path.join(RACINE, "interactions", "twitch.js"));
const daily = require(path.join(RACINE, "interactions", "daily.js"));
const reglages = require(path.join(RACINE, "interactions", "reglages.js"));
const unmute = require(path.join(RACINE, "interactions", "unmute.js"));
const sanctions = require(path.join(RACINE, "interactions", "sanctions.js"));
const concours = require(path.join(RACINE, "interactions", "concours.js"));
espionner(concours, "creerConcours");
espionner(concours, "participerConcours");
espionner(concours, "relancerTirage");
const sondage = require(path.join(RACINE, "interactions", "sondage.js"));
espionner(sondage, "creerSondage");
espionner(sondage, "voterSondage");
const anniversaire = require(path.join(RACINE, "interactions", "anniversaire.js"));
espionner(anniversaire, "enregistrerAnniversaire");
espionner(anniversaire, "supprimerAnniversaire");
const session = require(path.join(RACINE, "interactions", "session.js"));
espionner(session, "creerSession");
espionner(session, "repondreSession");
espionner(session, "annulerSession");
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
espionner(tickets, "ouvrirTicketDepuisMenu");
espionner(tickets, "ouvrirTicketAncienPanneau");
espionner(tickets, "demanderSuppressionTicket");
espionner(tickets, "supprimerSalonTicket");
espionner(tickets, "basculerVerrouTicket");
espionner(tickets, "prendreTicket");
espionner(tickets, "demanderSalonTickets");
espionner(tickets, "publierPanneauTicket");
espionner(tickets, "demanderRoleTickets");
espionner(tickets, "reinitialiserTickets");
espionner(twitch, "demanderSalonTwitch");
espionner(twitch, "afficherListeStreamers");
espionner(twitch, "demanderAjoutStreamer");
espionner(twitch, "demanderRetraitStreamer");
espionner(twitch, "demanderRoleTwitch");
espionner(twitch, "reinitialiserTwitch");
espionner(twitch, "choisirDelaiInactivite");
espionner(daily, "reclamerDailyXP");
espionner(daily, "ouvrirRecuperationDaily");
espionner(daily, "payerRecuperationCarriere");
espionner(daily, "payerRecuperationFalconix");
espionner(daily, "annulerRecuperationDaily");
espionner(daily, "demanderSalonDaily");
espionner(daily, "publierPanneauDaily");
espionner(sanctions, "choisirSanction");
espionner(sanctions, "appliquerSanction");
espionner(daily, "reinitialiserDaily");
espionner(bingo, "enregistrerSalonBingo");
espionner(tickets, "enregistrerSalonTickets");
espionner(tickets, "enregistrerRoleTickets");
espionner(twitch, "enregistrerSalonTwitch");
espionner(twitch, "enregistrerRoleTwitch");
espionner(twitch, "recevoirPseudoStreamer");
espionner(twitch, "enregistrerStreamer");
espionner(twitch, "retirerStreamer");
espionner(daily, "enregistrerSalonDaily");
espionner(daily, "basculerFalconixDaily");
espionner(daily, "ouvrirTauxDaily");
espionner(daily, "enregistrerTauxDaily");
const falconixServeur = require(path.join(RACINE, "interactions", "falconix.js"));
espionner(falconixServeur, "basculerFalconixServeur");
espionner(falconixServeur, "demanderMembreFalconix");
espionner(falconixServeur, "choisirMembreFalconix");
espionner(falconixServeur, "enregistrerMontantFalconix");
espionner(reglages, "demanderSalonBienvenue");
espionner(reglages, "enregistrerSalonBienvenue");
espionner(reglages, "demanderSalonImplications");
espionner(reglages, "enregistrerSalonImplications");
espionner(reglages, "demanderSalonIdees");
espionner(reglages, "enregistrerSalonIdees");
espionner(reglages, "demanderSalonAnnonces");
espionner(reglages, "enregistrerSalonAnnonces");
espionner(reglages, "demanderRoleBienvenue");
espionner(reglages, "enregistrerRoleBienvenue");
espionner(reglages, "demanderRoleReglement");
espionner(reglages, "enregistrerRoleReglement");
espionner(unmute, "ouvrirRaisonUnmute");
espionner(unmute, "unmuteAvecRaison");
erreurs.signalerErreur = async (interaction, erreur) => { signalements.push(erreur); };

// Fin anticipée et suite de la chaîne : la réclamation d'Apex (gererApexStats) est le dernier gestionnaire consulté
// avant la fin ; un bloc qui s'arrête n'y arrive jamais, un bloc qui ne s'arrête pas y arrive.
const { Collection } = require("discord.js");
const updateconfigEmbed = require(path.join(RACINE, "utils", "updateconfigEmbed.js"));
espionner(updateconfigEmbed, "updateConfigEmbed");
const menuReset = require(path.join(RACINE, "utils", "menuReset.js"));
espionner(menuReset, "reinitialiserMenu");
const apexStats = require(path.join(RACINE, "interactions", "apexStats.js"));
let observerApex = false;
apexStats.gererApexStats = async () => {
  if (observerApex) appels.push("gererApexStats");
  return false;
};
const interactionSetConfigModule = require(path.join(RACINE, "Events", "interactionsetconfig.js"));
interactionSetConfigModule.execute = async () => {
  appels.push("setconfig");
};
// Menus des journaux de /setconfig : le gestionnaire est espionné, chaque menu doit y arriver.
const setconfigEcrans = require(path.join(RACINE, "interactions", "setconfigEcrans.js"));
espionner(setconfigEcrans, "enregistrerJournaux");
// Base factice : les lectures renvoient docServeur (null par défaut), les écritures ne font rien.
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
let docServeur = null;
ServerConfig.findOne = async () => docServeur;
ServerConfig.findOneAndUpdate = async () => null;

// Les espions doivent être en place avant le chargement : interactionCreate.js lit ces fonctions à ce moment-là.
const interactionCreate = require(INTERACTION_CREATE);
const bot = { commands: new Map() };

// Interaction factice sur un serveur : un bouton, ou un menu déroulant si selection est vrai.
// composant : "button" (défaut), "string", "channel", "role", "user" ou "modal". selection reste accepté, pour "string".
function fausseInteraction(customId, { selection = false, composant = selection ? "string" : "button" } = {}) {
  const reponses = [];
  return {
    customId,
    reponses,
    values: ["1"],
    user: { id: "membre" },
    guild: { id: "serveur" },
    channel: { id: "salon" },
    client: { user: { id: "bot" }, channels: { cache: new Map(), fetch: async () => null } },
    deferred: false,
    replied: false,
    isButton: () => composant === "button",
    isStringSelectMenu: () => composant === "string",
    isChannelSelectMenu: () => composant === "channel",
    isRoleSelectMenu: () => composant === "role",
    isUserSelectMenu: () => composant === "user",
    isModalSubmit: () => composant === "modal",
    isCommand: () => false,
    reply: async (options) => { reponses.push(options); return {}; },
  };
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Routes : seule la bonne fonction est appelée. Options : selection (menu déroulant), bot (la fonction reçoit le client).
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
  ["TICKET_SELECT", "ouvrirTicketDepuisMenu", { selection: true }],
  ["CREATE_CHANNEL", "ouvrirTicketAncienPanneau"],
  ["DELETE_TICKET", "demanderSuppressionTicket"],
  ["VALID_DELETE", "supprimerSalonTicket"],
  ["TICKET_LOCK", "basculerVerrouTicket"],
  ["TICKET_CLAIM", "prendreTicket"],
  ["TICKET_BUTTON", "demanderSalonTickets"],
  ["TICKET_PUSH", "publierPanneauTicket", { bot: true }],
  ["TICKET_ROLE", "demanderRoleTickets"],
  ["TICKET_DESAC", "reinitialiserTickets"],
  ["TWITCH_BUTTON", "demanderSalonTwitch"],
  ["TWITCH_LISTE", "afficherListeStreamers"],
  ["TWITCH_ADD_STREAMER", "demanderAjoutStreamer"],
  ["TWITCH_REMOVE_STREAMER", "demanderRetraitStreamer"],
  ["TWITCH_ROLE", "demanderRoleTwitch"],
  ["TWITCH_DESAC", "reinitialiserTwitch"],
  ["TWITCH_DELAI", "choisirDelaiInactivite", { selection: true }],
  ["DAILYXP", "reclamerDailyXP", { bot: true }],
  ["RECUPDAILY_BUTTON", "ouvrirRecuperationDaily"],
  ["CONFIRM_RECUPDAILY_CAREER", "payerRecuperationCarriere"],
  ["CONFIRM_RECUPDAILY_FALCONIX", "payerRecuperationFalconix"],
  ["CANCEL_RECUPDAILY_BUTTON", "annulerRecuperationDaily"],
  ["DAILY_BUTTON", "demanderSalonDaily"],
  ["DAILY_PUSH", "publierPanneauDaily", { bot: true }],
  ["DAILY_DESAC", "reinitialiserDaily"],
  ["DAILY_FALCONIX_TOGGLE", "basculerFalconixDaily"],
  ["DAILY_FALCONIX_TAUX", "ouvrirTauxDaily"],
  ["DAILY_FALCONIX_TAUX_MODAL", "enregistrerTauxDaily", { composant: "modal" }],
  // Falconix du serveur (/setconfig, section Falconix) : interrupteur, puis ajout ou retrait pour un membre.
  ["FALCONIX_TOGGLE", "basculerFalconixServeur"],
  ["FALCONIX_AJOUTER", "demanderMembreFalconix"],
  ["FALCONIX_RETIRER", "demanderMembreFalconix"],
  ["FALCONIX_MEMBRE|ajouter", "choisirMembreFalconix", { composant: "user" }],
  ["FALCONIX_MONTANT|ajouter|111111111111111111", "enregistrerMontantFalconix", { composant: "modal" }],
  // Saisies par menus et formulaires : chaque menu ou fenêtre arrive à sa fonction d'enregistrement.
  ["DAILY_SALON_SELECT", "enregistrerSalonDaily", { composant: "channel" }],
  ["TICKET_SALON_SELECT", "enregistrerSalonTickets", { composant: "channel" }],
  ["TICKET_ROLE_SELECT", "enregistrerRoleTickets", { composant: "role" }],
  ["TWITCH_SALON_SELECT", "enregistrerSalonTwitch", { composant: "channel" }],
  ["TWITCH_ROLE_SELECT", "enregistrerRoleTwitch", { composant: "role" }],
  ["TWITCH_AJOUT_MODAL", "recevoirPseudoStreamer", { composant: "modal" }],
  ["TWITCH_MEMBRE_SELECT_Ninja_42", "enregistrerStreamer", { composant: "user" }],
  ["TWITCH_RETRAIT_SELECT", "retirerStreamer", { composant: "string" }],
  ["BINGO_SALON_SELECT_1234567890123456789", "enregistrerSalonBingo", { composant: "channel" }],
  // Menus des journaux (/setconfig, Log) : un menu par thème, et l'ancien menu unique des anciens messages.
  ["LOG_JOURNAUX_MODERATION", "enregistrerJournaux", { selection: true }],
  ["LOG_JOURNAUX_ECONOMIE", "enregistrerJournaux", { selection: true }],
  ["LOG_JOURNAUX_COMMUNAUTE", "enregistrerJournaux", { selection: true }],
  ["LOG_JOURNAUX", "enregistrerJournaux", { selection: true }],
  // Réglages par menus (bienvenue, règlement, implications, suggestions, annonces) et unmute par fenêtre.
  ["WELCOME_BUTTON", "demanderSalonBienvenue"],
  ["WELCOME_SALON_SELECT", "enregistrerSalonBienvenue", { composant: "channel" }],
  ["WELCOME_ROLE", "demanderRoleBienvenue"],
  ["WELCOME_ROLE_SELECT", "enregistrerRoleBienvenue", { composant: "role" }],
  ["REGL_ROLE", "demanderRoleReglement"],
  ["REGL_ROLE_SELECT", "enregistrerRoleReglement", { composant: "role" }],
  ["IMPLICATION_BUTTON", "demanderSalonImplications"],
  ["IMPLICATION_SALON_SELECT", "enregistrerSalonImplications", { composant: "channel" }],
  ["IDEE_BUTTON", "demanderSalonIdees"],
  ["IDEE_SALON_SELECT", "enregistrerSalonIdees", { composant: "channel" }],
  ["ANNONCE_BUTTON", "demanderSalonAnnonces"],
  ["ANNONCE_SALON_SELECT", "enregistrerSalonAnnonces", { composant: "channel" }],
  ["UNMUTE", "ouvrirRaisonUnmute"],
  ["UNMUTE_RAISON_111111111111111111_222222222222222222", "unmuteAvecRaison", { composant: "modal" }],
  ["SANCTION_TYPE_111111111111111111", "choisirSanction", { composant: "string" }],
  ["SANCTION_RAISON_timeout60_111111111111111111", "appliquerSanction", { composant: "modal" }],
  ["CONCOURS_CREER_MODAL", "creerConcours", { composant: "modal" }],
  ["CONCOURS_PARTICIPER", "participerConcours", { composant: "button" }],
  ["CONCOURS_RELANCER", "relancerTirage", { composant: "button" }],
  ["SONDAGE_CREER_MODAL", "creerSondage", { composant: "modal" }],
  ["SONDAGE_VOTER_1", "voterSondage", { composant: "button" }],
  ["ANNIVERSAIRE_MODAL", "enregistrerAnniversaire", { composant: "modal" }],
  ["ANNIVERSAIRE_SUPPRIMER", "supprimerAnniversaire", { composant: "button" }],
  ["SESSION_CREER_MODAL", "creerSession", { composant: "modal" }],
  ["SESSION_REPONSE_viens", "repondreSession", { composant: "button" }],
  ["SESSION_REPONSE_peut-etre", "repondreSession", { composant: "button" }],
  ["SESSION_REPONSE_quitter", "repondreSession", { composant: "button" }],
  ["SESSION_ANNULER", "annulerSession", { composant: "button" }],
];
for (const [customId, attendu, options = {}] of routes) {
  test(`${customId} → ${attendu}`, async () => {
    const interaction = fausseInteraction(customId, options);
    await interactionCreate.execute(interaction, bot);
    assert.deepStrictEqual(appels, [attendu]);
    if (options.bot) assert.strictEqual(derniersArguments[1], bot);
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

// Cas de fin anticipée et de suite (voir les espions ci-dessus).
function testAvecApex(nom, fonction) {
  test(nom, async () => {
    observerApex = true;
    try {
      await fonction();
    } finally {
      observerApex = false;
    }
  });
}

testAvecApex("LOG_DESAC : le salon est réinitialisé, puis la chaîne continue jusqu'à la réclamation d'Apex", async () => {
  const interaction = fausseInteraction("LOG_DESAC", { composant: "button" });
  await interactionCreate.execute(interaction, bot);
  assert.deepStrictEqual(appels, ["updateConfigEmbed", "gererApexStats"]);
  assert.deepStrictEqual(signalements.map((erreur) => erreur.message), []);
});

testAvecApex("LOG_BUTTON sans salon texte : la chaîne s'arrête, Apex n'est pas consulté", async () => {
  const interaction = { ...fausseInteraction("LOG_BUTTON", { composant: "button" }), guild: { id: "serveur", channels: { cache: new Collection() } } };
  await interactionCreate.execute(interaction, bot);
  assert.deepStrictEqual(appels, []);
  assert.deepStrictEqual(interaction.reponses, []);
  assert.deepStrictEqual(signalements.map((erreur) => erreur.message), []);
});

testAvecApex("panneau de rôles obsolète : réponse de dépannage, la chaîne s'arrête", async () => {
  const interaction = fausseInteraction("RoleCustomID", { composant: "string" });
  await interactionCreate.execute(interaction, bot);
  assert.deepStrictEqual(appels, ["reinitialiserMenu"]);
  assert.strictEqual(interaction.reponses.length, 1);
  assert.match(interaction.reponses[0].content, /n'est plus géré/);
});

testAvecApex("menu /setconfig : la commande est lancée, puis la chaîne continue jusqu'à Apex", async () => {
  const interaction = fausseInteraction(interactionSetConfigModule.name, { composant: "string" });
  await interactionCreate.execute(interaction, bot);
  assert.deepStrictEqual(appels, ["setconfig", "gererApexStats"]);
});

testAvecApex("validation du règlement : rôle donné, réponse de succès, la chaîne continue jusqu'à Apex", async () => {
  docServeur = { roleReglementID: "r1" };
  try {
    const interaction = {
      ...fausseInteraction("VALID_REGL", { composant: "button" }),
      guild: { id: "serveur", roles: { cache: new Collection([["r1", { id: "r1" }]]) } },
      member: { roles: { cache: new Collection(), add: async () => appels.push("roles.add") } },
    };
    await interactionCreate.execute(interaction, bot);
    assert.deepStrictEqual(appels, ["roles.add", "gererApexStats"]);
    assert.deepStrictEqual(interaction.reponses.map((reponse) => reponse.content), ["✅ Règlement validé. Bienvenue !"]);
  } finally {
    docServeur = null;
  }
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
