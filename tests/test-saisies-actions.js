"use strict";
// Tests des actions des saisies par menus : chaque menu ou fenêtre enregistre le bon réglage, et refuse les choix invalides.
// Lancement : node tests/test-saisies-actions.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { ComponentType, MessageFlags } = require("discord.js");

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

const daily = require(path.join(RACINE, "interactions", "daily.js"));
const tickets = require(path.join(RACINE, "interactions", "tickets.js"));
const twitch = require(path.join(RACINE, "interactions", "twitch.js"));
const bingo = require(path.join(RACINE, "interactions", "bingo.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const TwitchStreamers = require(path.join(RACINE, "models", "TwitchStreamers.js"));
const Bingo = require(path.join(RACINE, "models", "bingo.js"));
const Warning = require(path.join(RACINE, "models", "warns.js"));
const { unmuteRequests } = require(path.join(RACINE, "models", "shared.js"));
const reglages = require(path.join(RACINE, "interactions", "reglages.js"));
const unmute = require(path.join(RACINE, "interactions", "unmute.js"));

// Fausse interaction sur un serveur. Les réponses (reply, update, showModal) sont notées dans reponses.
function interactionFactice({ customId = "SANS_OBJET", values = [], serveur = "S1", salons = [], roles = [], positionBot = 5, champs = {}, panneau = null } = {}) {
  const reponses = [];
  const cacheSalons = new Map(salons.map((salon) => [salon.id, salon]));
  const cacheRoles = new Map(roles.map((role) => [role.id, role]));
  return {
    customId,
    values,
    user: { id: "membre" },
    client: { user: { id: "bot" } },
    guild: {
      id: serveur,
      name: "Serveur de test",
      channels: { cache: cacheSalons, fetch: async () => null },
      roles: { cache: cacheRoles },
      members: { fetch: async () => ({ roles: { highest: { position: positionBot } } }) },
    },
    channels: cacheSalons,
    roles: cacheRoles,
    channel: {
      messages: {
        fetch: async (id) => {
          if (!panneau || panneau.id !== id) throw new Error("message introuvable");
          return panneau;
        },
      },
    },
    fields: { getTextInputValue: (nom) => champs[nom] ?? "" },
    reponses,
    reply: async (options) => { reponses.push({ type: "reply", options }); return {}; },
    update: async (options) => { reponses.push({ type: "update", options }); return {}; },
    showModal: async (modale) => { reponses.push({ type: "modal", modale }); return {}; },
  };
}

// Remplace des méthodes pendant l'exécution de fonction, puis les restaure, même en cas d'erreur.
async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, nom]) => objet[nom]);
  remplacements.forEach(([objet, nom, faux]) => { objet[nom] = faux; });
  try {
    return await fonction();
  } finally {
    remplacements.forEach(([objet, nom], i) => { objet[nom] = originaux[i]; });
  }
}

// Écritures de base enregistrées, sans rien écrire réellement.
function fauxModele() {
  const appels = [];
  const enregistrer = (nom) => async (...args) => { appels.push({ nom, args }); return { deletedCount: 1 }; };
  return { appels, enregistrer };
}

function derniereReponse(interaction) {
  assert.ok(interaction.reponses.length >= 1, "aucune réponse");
  return interaction.reponses[interaction.reponses.length - 1];
}

function textedeReponse(reponse) {
  return reponse.options.content ?? "";
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// ---- Salons et rôles des réglages ----

test("daily : le bouton ouvre un menu de salon éphémère", async () => {
  const interaction = interactionFactice({ customId: "DAILY_BUTTON" });
  await daily.demanderSalonDaily(interaction);
  const reponse = derniereReponse(interaction);
  assert.strictEqual(reponse.options.flags, MessageFlags.Ephemeral);
  const menu = reponse.options.components[0].toJSON().components[0];
  assert.strictEqual(menu.type, ComponentType.ChannelSelect);
  assert.strictEqual(menu.custom_id, "DAILY_SALON_SELECT");
});

test("daily : le salon choisi est enregistré pour ce serveur", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["111"], salons: [{ id: "111", name: "daily" }] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => daily.enregistrerSalonDaily(interaction));
  assert.deepStrictEqual(modele.appels[0].args[0], { serverID: "S1" });
  assert.deepStrictEqual(modele.appels[0].args[1], { dailyChannelID: "111", dailyChannelName: "daily" });
  assert.strictEqual(derniereReponse(interaction).type, "update");
  assert.match(textedeReponse(derniereReponse(interaction)), /daily/);
});

test("daily : un salon absent du cache n'écrit rien", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["999"], salons: [] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => daily.enregistrerSalonDaily(interaction));
  assert.strictEqual(modele.appels.length, 0);
  assert.match(textedeReponse(derniereReponse(interaction)), /invalide/);
});

test("tickets : le salon choisi est enregistré dans ticketChannelID", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["222"], salons: [{ id: "222", name: "tickets" }] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => tickets.enregistrerSalonTickets(interaction));
  assert.deepStrictEqual(modele.appels[0].args[1], { ticketChannelID: "222", ticketChannelName: "tickets" });
});

test("tickets : le rôle administrateur valide est enregistré", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["r1"], roles: [{ id: "r1", name: "Admin", position: 3 }], positionBot: 5 });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => tickets.enregistrerRoleTickets(interaction));
  assert.deepStrictEqual(modele.appels[0].args[1], { ticketAdminRoleID: "r1", ticketAdminRoleName: "Admin" });
});

test("tickets : @everyone et un rôle au-dessus du bot sont refusés sans écriture", async () => {
  const modele = fauxModele();
  const everyone = interactionFactice({ values: ["S1"], roles: [{ id: "S1", name: "@everyone", position: 0 }] });
  const trop_haut = interactionFactice({ values: ["r2"], roles: [{ id: "r2", name: "Chef", position: 9 }], positionBot: 5 });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], async () => {
    await tickets.enregistrerRoleTickets(everyone);
    await tickets.enregistrerRoleTickets(trop_haut);
  });
  assert.strictEqual(modele.appels.length, 0);
  assert.match(textedeReponse(derniereReponse(everyone)), /everyone/);
  assert.match(textedeReponse(derniereReponse(trop_haut)), /inférieur/);
});

test("twitch : salon et rôle enregistrés dans les champs de la configuration Twitch", async () => {
  const modele = fauxModele();
  const salon = interactionFactice({ values: ["333"], salons: [{ id: "333", name: "twitch" }] });
  const role = interactionFactice({ values: ["r3"], roles: [{ id: "r3", name: "Live", position: 2 }], positionBot: 5 });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], async () => {
    await twitch.enregistrerSalonTwitch(salon);
    await twitch.enregistrerRoleTwitch(role);
  });
  assert.deepStrictEqual(modele.appels[0].args[1], { TwitchChannelID: "333", TwitchChannelName: "twitch" });
  assert.deepStrictEqual(modele.appels[1].args[1], { TwitchRoleID: "r3", TwitchRoleName: "Live" });
});

// ---- Streamers : formulaire, menu membre, menu de retrait ----

test("twitch : le bouton +1 ouvre une fenêtre avec le champ du pseudo", async () => {
  const interaction = interactionFactice({ customId: "TWITCH_ADD_STREAMER" });
  await twitch.demanderAjoutStreamer(interaction);
  const reponse = derniereReponse(interaction);
  assert.strictEqual(reponse.type, "modal");
  const modale = reponse.modale.toJSON();
  assert.strictEqual(modale.custom_id, "TWITCH_AJOUT_MODAL");
  assert.strictEqual(modale.components[0].components[0].custom_id, "TWITCH_PSEUDO");
  assert.strictEqual(modale.components[0].components[0].max_length, 25);
});

test("twitch : un pseudo valide ouvre le menu du membre Discord, avec le pseudo dans l'identifiant", async () => {
  const interaction = interactionFactice({ champs: { TWITCH_PSEUDO: "Ninja_42" } });
  await avecFaux([[TwitchStreamers, "exists", async () => null]], () => twitch.recevoirPseudoStreamer(interaction));
  const menu = derniereReponse(interaction).options.components[0].toJSON().components[0];
  assert.strictEqual(menu.type, ComponentType.UserSelect);
  assert.strictEqual(menu.custom_id, "TWITCH_MEMBRE_SELECT_Ninja_42");
});

test("twitch : un pseudo invalide ne propose aucun menu", async () => {
  const interaction = interactionFactice({ champs: { TWITCH_PSEUDO: "ninja 42" } });
  await twitch.recevoirPseudoStreamer(interaction);
  const reponse = derniereReponse(interaction);
  assert.match(textedeReponse(reponse), /invalide/);
  assert.strictEqual(reponse.options.components, undefined);
});

test("twitch : un pseudo déjà enregistré (sans tenir compte de la casse) est refusé", async () => {
  const interaction = interactionFactice({ champs: { TWITCH_PSEUDO: "ninja_42" } });
  await avecFaux([[TwitchStreamers, "exists", async () => ({ _id: "x" })]], () => twitch.recevoirPseudoStreamer(interaction));
  assert.match(textedeReponse(derniereReponse(interaction)), /déjà enregistré/);
});

test("twitch : le membre choisi est enregistré avec le pseudo lu dans l'identifiant du menu", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ customId: "TWITCH_MEMBRE_SELECT_Ninja_42", values: ["555"] });
  await avecFaux([[TwitchStreamers, "exists", async () => null], [TwitchStreamers, "create", modele.enregistrer("create")]], () => twitch.enregistrerStreamer(interaction));
  assert.deepStrictEqual(modele.appels[0].args[0], {
    twitchUsername: "Ninja_42", discordUserID: "555", serverID: "S1", serverName: "Serveur de test",
  });
  assert.match(textedeReponse(derniereReponse(interaction)), /ajouté/);
});

test("twitch : un streamer déjà présent n'est pas ajouté une seconde fois", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ customId: "TWITCH_MEMBRE_SELECT_Ninja_42", values: ["555"] });
  await avecFaux([[TwitchStreamers, "exists", async () => ({ _id: "x" })], [TwitchStreamers, "create", modele.enregistrer("create")]], () => twitch.enregistrerStreamer(interaction));
  assert.strictEqual(modele.appels.length, 0);
});

test("twitch : -1 sans streamer enregistré répond sans menu", async () => {
  const interaction = interactionFactice({ customId: "TWITCH_REMOVE_STREAMER" });
  await avecFaux([[TwitchStreamers, "find", async () => []]], () => twitch.demanderRetraitStreamer(interaction));
  const reponse = derniereReponse(interaction);
  assert.match(textedeReponse(reponse), /streamer enregistré sur ce serveur à supprimer/);
  assert.strictEqual(reponse.options.components, undefined);
});

test("twitch : -1 propose les streamers du serveur dans un menu déroulant", async () => {
  const liste = [{ twitchUsername: "Ninja_42", discordUserID: "555" }, { twitchUsername: "Other", discordUserID: "666" }];
  const interaction = interactionFactice({ customId: "TWITCH_REMOVE_STREAMER" });
  await avecFaux([[TwitchStreamers, "find", async () => liste]], () => twitch.demanderRetraitStreamer(interaction));
  const menu = derniereReponse(interaction).options.components[0].toJSON().components[0];
  assert.strictEqual(menu.type, ComponentType.StringSelect);
  assert.strictEqual(menu.custom_id, "TWITCH_RETRAIT_SELECT");
  assert.deepStrictEqual(menu.options.map((option) => option.value), ["Ninja_42", "Other"]);
});

test("twitch : le streamer choisi dans le menu est supprimé pour ce serveur", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ customId: "TWITCH_RETRAIT_SELECT", values: ["Ninja_42"] });
  await avecFaux([[TwitchStreamers, "deleteOne", async (filtre) => { modele.appels.push({ nom: "deleteOne", args: [filtre] }); return { deletedCount: 1 }; }]], () => twitch.retirerStreamer(interaction));
  assert.deepStrictEqual(modele.appels[0].args[0], { twitchUsername: "Ninja_42", serverID: "S1" });
  assert.match(textedeReponse(derniereReponse(interaction)), /supprimé/);
});

test("twitch : un streamer déjà supprimé répond sans erreur", async () => {
  const interaction = interactionFactice({ customId: "TWITCH_RETRAIT_SELECT", values: ["Fantome"] });
  await avecFaux([[TwitchStreamers, "deleteOne", async () => ({ deletedCount: 0 })]], () => twitch.retirerStreamer(interaction));
  assert.match(textedeReponse(derniereReponse(interaction)), /n'existe plus/);
});

// ---- Bingo : le panneau est mis à jour avec le nouveau salon ----

test("bingo : le bouton Modifier salon ouvre un menu de salon, avec l'identifiant du panneau", async () => {
  const interaction = interactionFactice({ customId: "BINGO_BUTTON", panneau: null });
  interaction.message = { id: "900" };
  await bingo.choisirSalonBingo(interaction);
  const menu = derniereReponse(interaction).options.components[0].toJSON().components[0];
  assert.strictEqual(menu.type, ComponentType.ChannelSelect);
  assert.strictEqual(menu.custom_id, "BINGO_SALON_SELECT_900");
});

test("bingo : le salon choisi est enregistré et le panneau affiche le nouveau salon", async () => {
  const modeleConfig = fauxModele();
  const modeleBingo = fauxModele();
  const modifications = [];
  const panneau = {
    id: "900",
    embeds: [{ data: { title: "Bingo", description: "𝐒alon actuel : `ancien`" } }],
    edit: async (options) => { modifications.push(options); return {}; },
  };
  const interaction = interactionFactice({
    customId: "BINGO_SALON_SELECT_900", values: ["444"], salons: [{ id: "444", name: "bingo" }], panneau,
  });
  await avecFaux([
    [ServerConfig, "updateOne", modeleConfig.enregistrer("updateOne")],
    [Bingo, "updateOne", modeleBingo.enregistrer("updateOne")],
    [Bingo, "findOne", () => ({ lean: async () => ({ etat: "inactif" }) })],
  ], () => bingo.enregistrerSalonBingo(interaction));
  assert.deepStrictEqual(modeleConfig.appels[0].args[1], { $set: { bingoChannelID: "444", bingoChannelName: "bingo" } });
  assert.strictEqual(modifications.length, 1, "le panneau doit être modifié");
  assert.strictEqual(modifications[0].components[0].toJSON().components[0].custom_id, "BINGO_PUSH");
  assert.match(textedeReponse(derniereReponse(interaction)), /mis à jour/);
});

test("bingo : si le panneau a disparu, le salon est tout de même enregistré", async () => {
  const modeleConfig = fauxModele();
  const interaction = interactionFactice({ customId: "BINGO_SALON_SELECT_900", values: ["444"], salons: [{ id: "444", name: "bingo" }], panneau: null });
  await avecFaux([
    [ServerConfig, "updateOne", modeleConfig.enregistrer("updateOne")],
    [Bingo, "updateOne", fauxModele().enregistrer("updateOne")],
  ], () => bingo.enregistrerSalonBingo(interaction));
  assert.strictEqual(modeleConfig.appels.length, 1);
  assert.match(textedeReponse(derniereReponse(interaction)), /mis à jour/);
});

// ---- Réglages de salon et de rôle (bienvenue, implications, suggestions, annonces, règlement) ----

test("réglages : chaque bouton ouvre un menu éphémère du bon type", async () => {
  const salon = interactionFactice({ customId: "WELCOME_BUTTON" });
  await reglages.demanderSalonBienvenue(salon);
  const menuSalon = derniereReponse(salon).options.components[0].toJSON().components[0];
  assert.strictEqual(menuSalon.type, ComponentType.ChannelSelect);
  assert.strictEqual(menuSalon.custom_id, "WELCOME_SALON_SELECT");
  assert.strictEqual(derniereReponse(salon).options.flags, MessageFlags.Ephemeral);

  const role = interactionFactice({ customId: "REGL_ROLE" });
  await reglages.demanderRoleReglement(role);
  const menuRole = derniereReponse(role).options.components[0].toJSON().components[0];
  assert.strictEqual(menuRole.type, ComponentType.RoleSelect);
  assert.strictEqual(menuRole.custom_id, "REGL_ROLE_SELECT");
});

test("réglages : le salon de bienvenue est enregistré dans welcomeChannelID", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["111"], salons: [{ id: "111", name: "bienvenue" }] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => reglages.enregistrerSalonBienvenue(interaction));
  assert.deepStrictEqual(modele.appels[0].args[1], { welcomeChannelID: "111", welcomeChannelName: "bienvenue" });
  assert.match(textedeReponse(derniereReponse(interaction)), /mis à jour avec succès : \*\*bienvenue\*\*/);
});

test("réglages : le salon des annonces garde le nom de champ existant (AnnoucementChannelID)", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["222"], salons: [{ id: "222", name: "annonces" }] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => reglages.enregistrerSalonAnnonces(interaction));
  assert.deepStrictEqual(modele.appels[0].args[1], { AnnoucementChannelID: "222", AnnoucementChannelName: "annonces" });
});

test("réglages : suggestions et implications écrivent leurs propres champs", async () => {
  const modele = fauxModele();
  const idees = interactionFactice({ values: ["333"], salons: [{ id: "333", name: "idees" }] });
  const implications = interactionFactice({ values: ["444"], salons: [{ id: "444", name: "implications" }] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], async () => {
    await reglages.enregistrerSalonIdees(idees);
    await reglages.enregistrerSalonImplications(implications);
  });
  assert.deepStrictEqual(modele.appels[0].args[1], { suggestionsChannelID: "333", suggestionsChannelName: "idees" });
  assert.deepStrictEqual(modele.appels[1].args[1], { implicationsChannelID: "444", implicationsChannelName: "implications" });
});

test("réglages : un salon absent du cache n'écrit rien", async () => {
  const modele = fauxModele();
  const interaction = interactionFactice({ values: ["999"], salons: [] });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], () => reglages.enregistrerSalonIdees(interaction));
  assert.strictEqual(modele.appels.length, 0);
  assert.match(textedeReponse(derniereReponse(interaction)), /invalide/);
});

test("réglages : le rôle de bienvenue valide est enregistré, @everyone est refusé", async () => {
  const modele = fauxModele();
  const valide = interactionFactice({ values: ["r5"], roles: [{ id: "r5", name: "Nouveau", position: 2 }], positionBot: 5 });
  const everyone = interactionFactice({ values: ["S1"], roles: [{ id: "S1", name: "@everyone", position: 0 }], positionBot: 5 });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], async () => {
    await reglages.enregistrerRoleBienvenue(valide);
    await reglages.enregistrerRoleBienvenue(everyone);
  });
  assert.strictEqual(modele.appels.length, 1);
  assert.deepStrictEqual(modele.appels[0].args[1], { roleWelcomeID: "r5", roleWelcomeName: "Nouveau" });
  assert.match(textedeReponse(derniereReponse(everyone)), /everyone/);
});

test("réglages : le rôle du règlement est enregistré dans roleReglementID, un rôle trop haut est refusé", async () => {
  const modele = fauxModele();
  const valide = interactionFactice({ values: ["r6"], roles: [{ id: "r6", name: "Membre", position: 3 }], positionBot: 5 });
  const trop_haut = interactionFactice({ values: ["r7"], roles: [{ id: "r7", name: "Chef", position: 8 }], positionBot: 5 });
  await avecFaux([[ServerConfig, "findOneAndUpdate", modele.enregistrer("findOneAndUpdate")]], async () => {
    await reglages.enregistrerRoleReglement(valide);
    await reglages.enregistrerRoleReglement(trop_haut);
  });
  assert.strictEqual(modele.appels.length, 1);
  assert.deepStrictEqual(modele.appels[0].args[1], { roleReglementID: "r6", roleReglementName: "Membre" });
  assert.match(textedeReponse(derniereReponse(trop_haut)), /inférieur/);
});

// ---- Unmute : la raison se saisit dans une fenêtre, puis part dans le journal ----

// Fausse interaction de message des logs : membres, salon de logs et message d'origine sont fournis par le test.
function interactionUnmute({ customId = "UNMUTE", champs = {}, membre = null, salonLogs = null, messageOriginal = null } = {}) {
  const reponses = [];
  const roleMuted = { id: "900", name: "丨𝐌uted", delete: async () => {} };
  const salons = new Map();
  if (salonLogs) salons.set(salonLogs.id, salonLogs);
  return {
    customId,
    reponses,
    user: { id: "modo", username: "Modo", displayAvatarURL: () => "https://cdn.exemple/modo.png" },
    message: { id: "222222222222222222" },
    fields: { getTextInputValue: (nom) => champs[nom] ?? "" },
    guild: {
      id: "S1",
      channels: { cache: salons, fetch: async () => null },
      roles: { cache: { find: (fn) => (fn(roleMuted) ? roleMuted : undefined) } },
      members: {
        fetch: async (id) => {
          if (!membre || membre.id !== id) throw new Error("membre introuvable");
          return membre;
        },
        cache: { some: () => false },
      },
    },
    channel: {
      messages: {
        fetch: async (id) => {
          if (!messageOriginal || messageOriginal.id !== id) throw new Error("message introuvable");
          return messageOriginal;
        },
      },
    },
    reply: async (options) => { reponses.push({ type: "reply", options }); return {}; },
    showModal: async (modale) => { reponses.push({ type: "modal", modale }); return {}; },
    roleMuted,
  };
}

test("unmute : le bouton ouvre une fenêtre dont l'identifiant porte le membre et le message", async () => {
  unmuteRequests.set("222222222222222222", "111111111111111111");
  try {
    const interaction = interactionUnmute({ membre: { id: "111111111111111111", user: { tag: "Cible#0001", username: "Cible" } } });
    await unmute.ouvrirRaisonUnmute(interaction);
    const reponse = derniereReponse(interaction);
    assert.strictEqual(reponse.type, "modal");
    assert.strictEqual(reponse.modale.toJSON().custom_id, "UNMUTE_RAISON_111111111111111111_222222222222222222");
    assert.strictEqual(reponse.modale.toJSON().components[0].components[0].style, 2, "champ en paragraphe attendu");
  } finally {
    unmuteRequests.delete("222222222222222222");
  }
});

test("unmute : sans membre connu pour ce message, aucune fenêtre ne s'ouvre", async () => {
  const interaction = interactionUnmute({});
  await unmute.ouvrirRaisonUnmute(interaction);
  const reponse = derniereReponse(interaction);
  assert.strictEqual(reponse.type, "reply");
  assert.match(reponse.options.content, /non trouvé/);
});

test("unmute : la raison saisie retire le rôle Muted, journalise la raison et retire le bouton des logs", async () => {
  const retires = [];
  const journal = [];
  const modifications = [];
  const suppressions = [];
  const membre = {
    id: "111111111111111111",
    user: { tag: "Cible#0001", username: "Cible" },
    roles: { remove: async (role) => { retires.push(role.id); } },
  };
  const salonLogs = { id: "333333333333333333", send: async (options) => { journal.push(options); } };
  const messageOriginal = { id: "222222222222222222", embeds: [{ title: "Mute" }], edit: async (options) => { modifications.push(options); } };
  const interaction = interactionUnmute({
    customId: "UNMUTE_RAISON_111111111111111111_222222222222222222",
    champs: { UNMUTE_RAISON_CHAMP: "  Bon comportement  " },
    membre, salonLogs, messageOriginal,
  });

  await avecFaux([
    [ServerConfig, "findOne", async () => ({ logChannelID: "333333333333333333" })],
    [Warning, "deleteOne", async (filtre) => { suppressions.push(filtre); return { deletedCount: 1 }; }],
  ], () => unmute.unmuteAvecRaison(interaction));

  assert.deepStrictEqual(retires, ["900"]);
  assert.deepStrictEqual(suppressions, [{ userId: "111111111111111111", guildId: "S1" }]);
  assert.strictEqual(journal.length, 1);
  assert.match(journal[0].embeds[0].toJSON().description, /Bon comportement\./);
  assert.deepStrictEqual(modifications[0].components, []);
  assert.match(derniereReponse(interaction).options.content, /Cible/);
});

test("unmute : un identifiant de fenêtre invalide n'exécute rien", async () => {
  const retires = [];
  const membre = { id: "111111111111111111", user: { tag: "Cible#0001" }, roles: { remove: async () => { retires.push(true); } } };
  const interaction = interactionUnmute({ customId: "UNMUTE_RAISON_pas-un-id_222222222222222222", champs: { UNMUTE_RAISON_CHAMP: "x" }, membre });
  await avecFaux([[Warning, "deleteOne", async () => { throw new Error("ne doit pas être appelé"); }]], () => unmute.unmuteAvecRaison(interaction));
  assert.strictEqual(retires.length, 0);
  assert.match(derniereReponse(interaction).options.content, /non trouvé/);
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
