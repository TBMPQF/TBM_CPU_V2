"use strict";
// Tests du bonus quotidien et des récupérations : deux demandes simultanées ne comptent qu'une fois, l'XP gagnée par un
// message pendant la réclamation n'est pas écrasée, et une récupération n'est débitée qu'une fois.
// Lancement : node tests/test-daily-atomique.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, la base est une petite base en mémoire qui applique les filtres et $set/$inc,
// et le chargement d'image est remplacé (le rendu télécharge ses images sinon).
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

// Remplacés avant de charger le quotidien, qui reprend ces fonctions au chargement.
const canvas = require("@napi-rs/canvas");
// Chaque URL chargée est notée : le cache d'images est propre au processus, donc une URL ne doit l'être qu'une fois.
const chargements = [];
canvas.loadImage = async (source) => {
  chargements.push(source);
  return canvas.createCanvas(2, 2);
};
const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
configServeur.configServeur = async () => null;

const User = require(path.join(RACINE, "models", "experience.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const daily = require(path.join(RACINE, "interactions", "daily.js"));

const ID_SERVEUR = "100000000000000001";
const ID_MEMBRE = "100000000000000002";
const HEURE = 60 * 60 * 1000;

// Base en mémoire : une seule fiche. Les lectures donnent une copie, comme un document lu.
let fiche = null;
let actionApresLecture = null;

function copie(source) {
  return { ...source, lastDaily: source.lastDaily ? new Date(source.lastDaily) : source.lastDaily };
}
function correspond(source, filtre) {
  return Object.entries(filtre).every(([cle, attendu]) => {
    const valeur = source[cle];
    if (attendu === null) return valeur === null || valeur === undefined;
    if (attendu instanceof Date) return valeur instanceof Date && valeur.getTime() === attendu.getTime();
    return valeur === attendu;
  });
}
function appliquer(source, maj) {
  for (const [cle, valeur] of Object.entries(maj.$set ?? {})) source[cle] = valeur;
  for (const [cle, valeur] of Object.entries(maj.$inc ?? {})) source[cle] = (Number(source[cle]) || 0) + valeur;
}

// Comme Mongoose : save() n'écrit que les champs modifiés depuis la lecture, avec leur valeur de lecture.
function documentLu(source) {
  const lecture = copie(source);
  const origine = copie(source);
  Object.defineProperty(lecture, "save", {
    value: async () => {
      for (const cle of Object.keys(lecture)) {
        if (JSON.stringify(lecture[cle]) !== JSON.stringify(origine[cle])) fiche[cle] = lecture[cle];
      }
    },
  });
  return lecture;
}

User.findOne = async (filtre) => {
  if (!fiche || !correspond(fiche, filtre)) return null;
  const lecture = documentLu(fiche);
  if (actionApresLecture) {
    const action = actionApresLecture;
    actionApresLecture = null;
    action();
  }
  return lecture;
};
User.findOneAndUpdate = async (filtre, maj, options = {}) => {
  if (!fiche || !correspond(fiche, filtre)) return null;
  const avant = copie(fiche);
  appliquer(fiche, maj);
  return options.returnDocument === 'after' ? copie(fiche) : avant;
};
ServerConfig.findOne = async () => null;

function nouvelleFiche(surcharges = {}) {
  return {
    userID: ID_MEMBRE, serverID: ID_SERVEUR, username: "tester",
    xp: 1000, careerXP: 1000, level: 5, prestige: 0,
    consecutiveDaily: 3, maxDaily: 3, lostConsecutiveDaily: 0,
    malusDaily: 0, malusDuration: 0, falconix: 0, jetonsRattrapage: 0,
    lastDaily: new Date(Date.now() - 30 * HEURE),
    ...surcharges,
  };
}

// Interaction minimale : chaque réponse est notée dans la liste donnée.
function fauxInteraction(reponses) {
  return {
    guild: { id: ID_SERVEUR, channels: { cache: new Map() }, roles: { cache: new Map() } },
    user: {
      id: ID_MEMBRE, username: "tester", tag: "tester#0001",
      displayAvatarURL: () => "https://cdn.example.test/a.png",
    },
    member: null,
    reply: async (options) => { reponses.push({ type: "reply", ...options }); return {}; },
    deferReply: async (options) => { reponses.push({ type: "defer", ...options }); return {}; },
    editReply: async (options) => { reponses.push({ type: "editReply", ...options }); return {}; },
  };
}

const bot = { channels: { cache: new Map() } };
const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

test("un double clic sur le bonus quotidien n'annonce qu'une récompense et n'ajoute l'XP qu'une fois", async () => {
  fiche = nouvelleFiche();
  const reponses1 = [];
  const reponses2 = [];
  await Promise.all([
    daily.reclamerDailyXP(fauxInteraction(reponses1), bot),
    daily.reclamerDailyXP(fauxInteraction(reponses2), bot),
  ]);
  const annonces = [...reponses1, ...reponses2].filter((reponse) => reponse.embeds);
  assert.strictEqual(annonces.length, 1, "une seule récompense doit être annoncée");
  assert.strictEqual(fiche.xp, 1000 + 200, "le bonus de 200 XP ne doit être ajouté qu'une fois");
  assert.strictEqual(fiche.consecutiveDaily, 4, "la série ne doit avancer qu'une fois");
});

test("un message gagné pendant la réclamation n'est pas écrasé par le bonus", async () => {
  fiche = nouvelleFiche({ xp: 1000 });
  actionApresLecture = () => { fiche.xp += 50; };
  await daily.reclamerDailyXP(fauxInteraction([]), bot);
  assert.strictEqual(fiche.xp, 1000 + 50 + 200, "les 50 XP du message et les 200 du bonus doivent s'additionner");
});

test("une récupération de Daily payée en Falconix n'est débitée qu'une fois", async () => {
  fiche = nouvelleFiche({
    lostConsecutiveDaily: 5, falconix: 3, consecutiveDaily: 0,
    lastDaily: new Date(Date.now() - 100 * HEURE),
  });
  const reponses1 = [];
  const reponses2 = [];
  await Promise.all([
    daily.payerRecuperationFalconix(fauxInteraction(reponses1)),
    daily.payerRecuperationFalconix(fauxInteraction(reponses2)),
  ]);
  assert.strictEqual(fiche.falconix, 2, "un seul Falconix doit être débité");
  assert.strictEqual(fiche.lostConsecutiveDaily, 0, "la série manquée est rendue une seule fois");
  const refus = [...reponses1, ...reponses2].filter((reponse) => reponse.type === "editReply" && typeof reponse.content === "string");
  assert.strictEqual(refus.length, 1, "la seconde demande doit être refusée");
});

test("la carte de récupération ne retélécharge pas ses images à chaque ouverture", async () => {
  fiche = nouvelleFiche({ lostConsecutiveDaily: 2, consecutiveDaily: 0, lastDaily: new Date(Date.now() - 60 * HEURE) });
  const reponses = [];
  await daily.ouvrirRecuperationDaily(fauxInteraction(reponses));
  await daily.ouvrirRecuperationDaily(fauxInteraction(reponses));
  const cartes = reponses.filter((reponse) => reponse.type === "editReply" && reponse.files);
  assert.strictEqual(cartes.length, 2, "la carte doit être affichée à chaque ouverture");
  assert.strictEqual(new Set(chargements).size, chargements.length, `une image ne doit être chargée qu'une fois : ${chargements.join(", ")}`);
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
