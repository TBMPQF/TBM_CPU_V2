"use strict";
// Outils partagés par les tests des niveaux (test-niveaux-*.js, test-niveaux.js) : configuration factice, base en mémoire qui
// applique les filtres et les $set/$inc, serveur, rôles et membres factices. Ce module ne contient aucun test.
// Il applique ses remplacements au chargement : il doit être requis avant models/levelUp.js, interactions/daily.js ou
// commands/fun/chifoumi.js, qui reprennent configServeur au chargement.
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

// Le chargement d'image est remplacé : le rendu télécharge ses images sinon.
const canvas = require("@napi-rs/canvas");
canvas.loadImage = async () => canvas.createCanvas(2, 2);

const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
configServeur.configServeur = async () => null;

const User = require(path.join(RACINE, "models", "experience.js"));
const ServerRole = require(path.join(RACINE, "models", "serverRole.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));

// Collection minimale : une Map avec les méthodes que le code utilise sur les caches de discord.js.
class Collection extends Map {
  filter(fonction) {
    const resultat = new Collection();
    for (const [cle, valeur] of this) if (fonction(valeur)) resultat.set(cle, valeur);
    return resultat;
  }
  sort(fonction) {
    return new Collection([...this.entries()].sort((a, b) => fonction(a[1], b[1])));
  }
  first() {
    return this.values().next().value;
  }
}

function correspond(source, filtre) {
  return Object.entries(filtre).every(([cle, attendu]) => {
    const valeur = source[cle];
    if (attendu === null) return valeur === null || valeur === undefined;
    if (attendu instanceof Date) return valeur instanceof Date && valeur.getTime() === attendu.getTime();
    if (attendu && typeof attendu === "object") {
      return Object.entries(attendu).every(([operateur, argument]) => {
        switch (operateur) {
          case "$gte": return Number(valeur) >= argument;
          case "$lte": return Number(valeur) <= argument;
          case "$lt": return Number(valeur) < argument;
          default: throw new Error(`opérateur non géré dans le test : ${operateur}`);
        }
      });
    }
    return valeur === attendu;
  });
}

function appliquer(source, maj) {
  for (const [cle, valeur] of Object.entries(maj.$set ?? {})) source[cle] = valeur;
  for (const [cle, valeur] of Object.entries(maj.$inc ?? {})) source[cle] = (Number(source[cle]) || 0) + valeur;
}

function copie(source) {
  return { ...source, lastDaily: source.lastDaily instanceof Date ? new Date(source.lastDaily) : source.lastDaily };
}

// Remplace findOne, findOneAndUpdate et updateOne du modèle par une base en mémoire. Une lecture renvoie une copie.
// `actionApresLecture` : action venue d'ailleurs (un gain de message) exécutée juste après la prochaine lecture.
function installerUtilisateurs(modele = User) {
  const base = { docs: [], actionApresLecture: null, ecritures: 0 };
  const trouver = (filtre) => base.docs.find((doc) => correspond(doc, filtre));

  modele.findOne = async (filtre) => {
    const doc = trouver(filtre);
    const lecture = doc ? copie(doc) : null;
    if (base.actionApresLecture) {
      const action = base.actionApresLecture;
      base.actionApresLecture = null;
      action();
    }
    return lecture;
  };
  modele.findOneAndUpdate = async (filtre, maj, options = {}) => {
    const doc = trouver(filtre);
    if (!doc) return null;
    const avant = copie(doc);
    appliquer(doc, maj);
    return options.returnDocument === "after" ? copie(doc) : avant;
  };
  modele.updateOne = async (filtre, maj) => {
    const doc = trouver(filtre);
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    appliquer(doc, maj);
    base.ecritures += 1;
    return { matchedCount: 1, modifiedCount: 1 };
  };
  return base;
}

// Configuration des rôles de niveau, au format stocké : prestigeN → { niveau: [identifiant, nom] }.
function installerRoles(configuration) {
  const doc = {};
  for (let i = 0; i <= 10; i += 1) {
    const niveaux = configuration[i] ?? {};
    doc[`prestige${i}Roles`] = new Map(Object.entries(niveaux));
  }
  ServerRole.findOne = async () => doc;
  return doc;
}

// Configuration du serveur : salon des logs et journaux actifs.
function installerConfigServeur(logChannelID, journauxDesactives = []) {
  ServerConfig.findOne = async () => ({ logChannelID, journauxDesactives });
}

function fauxSalonLog() {
  const messages = [];
  return {
    messages,
    send: async (options) => {
      messages.push(options);
      return {};
    },
  };
}

// Serveur factice : `roles` est une liste { id, name, editable? }, `salons` une table identifiant → salon.
function fauxServeur({ id, roles = [], salons = {} }) {
  const roleMap = new Collection();
  for (const role of roles) roleMap.set(role.id, { editable: true, ...role });
  const salonMap = new Collection(Object.entries(salons));
  return {
    id,
    roles: { cache: roleMap, fetch: async (identifiant) => roleMap.get(identifiant) ?? null },
    channels: { cache: salonMap },
  };
}

// Membre factice porteur des rôles donnés (identifiants). add/remove modifient le cache, comme discord.js.
function fauxMembre(serveur, identifiantsRoles = [], { id = "100000000000000002", nom = "tester" } = {}) {
  const cache = new Collection();
  for (const identifiant of identifiantsRoles) cache.set(identifiant, serveur.roles.cache.get(identifiant));
  const user = { id, username: nom, tag: `${nom}#0001`, displayAvatarURL: () => "https://cdn.example.test/a.png" };
  return {
    id,
    user,
    guild: serveur,
    roles: {
      cache,
      add: async (role) => {
        const objet = typeof role === "string" ? serveur.roles.cache.get(role) : role;
        cache.set(objet.id, objet);
      },
      remove: async (role) => {
        const objet = typeof role === "string" ? serveur.roles.cache.get(role) : role;
        cache.delete(objet.id);
      },
    },
    fetch: async () => {},
  };
}

// Interaction factice pour le daily : chaque réponse est notée dans `reponses`.
function fauxInteraction({ serveur, membre, reponses }) {
  return {
    guild: serveur,
    member: membre,
    user: membre.user,
    client: { channels: { cache: serveur.channels.cache, fetch: async () => null } },
    reply: async (options) => { reponses.push({ type: "reply", ...options }); return {}; },
    deferReply: async (options) => { reponses.push({ type: "defer", ...options }); return {}; },
    editReply: async (options) => { reponses.push({ type: "editReply", ...options }); return {}; },
  };
}

// Texte d'un champ d'embed (EmbedBuilder), par son nom.
function champ(embed, nom) {
  const trouve = embed.data.fields.find((item) => item.name === nom);
  return trouve ? trouve.value : undefined;
}

module.exports = {
  User, ServerRole, ServerConfig, configServeur, canvas, Collection,
  installerUtilisateurs, installerRoles, installerConfigServeur,
  fauxSalonLog, fauxServeur, fauxMembre, fauxInteraction, champ,
};
