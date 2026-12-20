"use strict";
// Réinitialisation des rôles pour niveaux (/setconfig → Rôles) : une confirmation, puis un effacement, sans toucher aux membres.
// Lancement : node tests/test-roles-niveaux.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes de ServerRole sont remplacées par des faux pendant chaque test.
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

const ServerRole = require(path.join(RACINE, "models", "serverRole.js"));
const menu = require(path.join(RACINE, "utils", "menuRoles.js"));
const { updateConfigEmbed } = require(path.join(RACINE, "utils", "updateconfigEmbed.js"));
// Discord rend la couleur en nombre : c'est #b3c7ff, la couleur bleue de /setconfig.
const COULEUR_SETCONFIG = 0xb3c7ff;

const ID_SERVEUR = "100000000000000001";

// Ce que la base rend pour ce serveur (lu en « lean ») : trois niveaux, sur deux prestiges.
const DOC_TROIS_NIVEAUX = {
  serverID: ID_SERVEUR,
  serverName: "Serveur test",
  prestige0Roles: { "1": ["10", "Membre"], "5": ["20", "Actif"] },
  prestige3Roles: { "10": ["30", "Ancien"] },
};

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

// Faux de la base : lecture du document donné (ou absence), et effacement enregistré dans `suppressions`.
function fauxBase(doc, suppressions) {
  return [
    [ServerRole, "findOne", () => ({ lean: async () => doc })],
    [ServerRole, "deleteOne", async (filtre) => {
      suppressions.push(filtre);
      return { deletedCount: 1 };
    }],
  ];
}

// Interaction minimale : chaque appel à Discord est gardé dans `appels`. Toucher un membre fait échouer le test.
function fauxInteraction(customId) {
  const appels = [];
  return {
    appels,
    customId,
    guild: {
      id: ID_SERVEUR,
      name: "Serveur test",
      members: {
        fetch: async () => {
          throw new Error("les membres ne doivent pas être touchés");
        },
      },
    },
    update: async (options) => {
      appels.push(["update", options]);
      return options;
    },
    deferUpdate: async () => {
      appels.push(["deferUpdate"]);
    },
    editReply: async (options) => {
      appels.push(["editReply", options]);
      return options;
    },
  };
}

// Un message en JSON, comme Discord le reçoit : l'embed et les boutons à plat.
function enJson(options) {
  const embedBrut = options.embeds[0];
  const embed = typeof embedBrut.toJSON === "function" ? embedBrut.toJSON() : embedBrut;
  const boutons = options.components.flatMap((rangee) => (typeof rangee.toJSON === "function" ? rangee.toJSON() : rangee).components);
  return { embed, boutons, content: options.content };
}

function trouver(boutons, customId) {
  const bouton = boutons.find((b) => b.custom_id === customId);
  assert.ok(bouton, `bouton ${customId} introuvable`);
  return bouton;
}

test("compter les niveaux : seuls ceux qui ont un rôle comptent, tous prestiges confondus", () => {
  assert.strictEqual(menu.compterNiveauxConfigures(null), 0);
  assert.strictEqual(menu.compterNiveauxConfigures(DOC_TROIS_NIVEAUX), 3);
  // Un ancien format (identifiant seul), une valeur vide, et un champ qui n'est pas un prestige : seul le premier niveau compte.
  assert.strictEqual(menu.compterNiveauxConfigures({ prestige0Roles: { "1": "10", "2": null }, serverName: "x" }), 1);
});

test("écran : « Réinitialiser » grisé sans niveau, actif avec des niveaux ; le texte n'hérite d'aucun ancien contenu", () => {
  const vide = enJson(menu.construireEcranRoles(0));
  assert.strictEqual(vide.embed.color, COULEUR_SETCONFIG);
  assert.strictEqual(vide.content, "", "pas de texte hérité d'un autre écran");
  assert.strictEqual(Boolean(trouver(vide.boutons, "ROLES_DESAC").disabled), true, "rien à effacer : bouton grisé");
  assert.ok(vide.embed.description.includes("📊 **𝐍iveaux configurés** : `0`"), "compteur à zéro");

  const rempli = enJson(menu.construireEcranRoles(3));
  assert.strictEqual(Boolean(trouver(rempli.boutons, "ROLES_DESAC").disabled), false, "des niveaux à effacer : bouton actif");
  assert.strictEqual(trouver(rempli.boutons, "ROLES_DESAC").style, ButtonStyle.Danger, "bouton rouge");
  assert.ok(rempli.embed.description.includes("📊 **𝐍iveaux configurés** : `3`"), "compteur à trois");
  assert.ok(trouver(rempli.boutons, "ROLE_LISTE"), "la liste des prestiges reste accessible");
});

test("« Réinitialiser » : une confirmation d'abord, et rien n'est effacé", async () => {
  const suppressions = [];
  const interaction = fauxInteraction("ROLES_DESAC");
  await avecFaux(fauxBase(DOC_TROIS_NIVEAUX, suppressions), () => menu.demanderReinitialisationRoles(interaction));

  assert.strictEqual(interaction.appels.length, 1, "un seul appel : l'écran de confirmation");
  const json = enJson(interaction.appels[0][1]);
  assert.ok(json.embed.description.includes("`3` niveaux"), "le nombre de niveaux oubliés est annoncé");
  assert.ok(json.embed.description.includes("gardent les rôles"), "les membres sont rassurés");
  assert.strictEqual(trouver(json.boutons, "ROLES_DESAC_OUI").style, ButtonStyle.Danger);
  assert.ok(trouver(json.boutons, "ROLES_ANNULER"), "un bouton « Annuler »");
  assert.strictEqual(suppressions.length, 0, "aucun effacement avant « Oui »");
});

test("« Réinitialiser » sans niveau : on le dit, sans proposer de confirmation", async () => {
  const suppressions = [];
  const interaction = fauxInteraction("ROLES_DESAC");
  await avecFaux(fauxBase(null, suppressions), () => menu.demanderReinitialisationRoles(interaction));

  const json = enJson(interaction.appels[0][1]);
  assert.ok(json.embed.description.includes("Aucun rôle pour niveaux à réinitialiser"));
  assert.ok(!json.boutons.some((b) => b.custom_id === "ROLES_DESAC_OUI"), "pas de bouton « Oui »");
  assert.strictEqual(suppressions.length, 0);
});

test("« Oui » : tous les niveaux sont oubliés, un seul effacement, et les membres ne sont pas touchés", async () => {
  const suppressions = [];
  const interaction = fauxInteraction("ROLES_DESAC_OUI");
  await avecFaux(fauxBase(DOC_TROIS_NIVEAUX, suppressions), () => menu.reinitialiserRolesNiveaux(interaction));

  assert.deepStrictEqual(suppressions, [{ serverID: ID_SERVEUR }], "un effacement, pour ce serveur seulement");
  assert.deepStrictEqual(interaction.appels.map(([nom]) => nom), ["deferUpdate", "editReply"]);
  const json = enJson(interaction.appels[1][1]);
  assert.ok(json.embed.description.includes("sont réinitialisés"), "le résultat est annoncé");
  assert.ok(json.embed.description.includes("Les membres gardent"), "les rôles des membres sont rappelés");
  assert.ok(json.embed.description.includes("📊 **𝐍iveaux configurés** : `0`"), "le compteur repart à zéro");
  assert.strictEqual(Boolean(trouver(json.boutons, "ROLES_DESAC").disabled), true, "plus rien à effacer");
});

test("« Annuler » : retour à l'écran, sans rien effacer", async () => {
  const suppressions = [];
  const interaction = fauxInteraction("ROLES_ANNULER");
  await avecFaux(fauxBase(DOC_TROIS_NIVEAUX, suppressions), () => menu.revenirEcranRoles(interaction));

  const json = enJson(interaction.appels[0][1]);
  assert.ok(json.embed.description.includes("📊 **𝐍iveaux configurés** : `3`"), "les niveaux sont toujours là");
  assert.ok(trouver(json.boutons, "ROLES_DESAC"), "le bouton Réinitialiser revient");
  assert.strictEqual(suppressions.length, 0);
});

test("mise à jour d'un salon : une valeur qui contient « $& » reste telle quelle", async () => {
  const interaction = {
    message: { embeds: [{ description: "📌 **𝐒alon actuel** : `ancien`" }], components: [] },
    update: async (options) => options,
  };
  const options = await updateConfigEmbed(interaction, "𝐒alon actuel", "a$&b", []);
  assert.strictEqual(options.embeds[0].data.description, "📌 **𝐒alon actuel** : `a$&b`");
});

test("routage : les trois boutons ont une route dans le routeur", () => {
  const source = fs.readFileSync(path.join(RACINE, "Events", "interactionCreate.js"), "utf8");
  for (const id of ["ROLES_DESAC", "ROLES_DESAC_OUI", "ROLES_ANNULER"]) {
    assert.ok(source.includes(`parId("${id}"`), `${id} n'a pas de route : le bouton ne ferait rien`);
  }
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      console.log(`✔ ${nom}`);
    } catch (erreur) {
      echecs++;
      console.log(`✘ ${nom}\n    ${erreur.message}`);
    }
  }
  if (echecs === 0) console.log(`Tous les tests passent (${tests.length}).`);
  else console.log(`${echecs} échec(s) sur ${tests.length}.`);
  process.exitCode = echecs === 0 ? 0 : 1;
}

executerTests();
