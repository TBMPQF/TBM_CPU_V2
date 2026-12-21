"use strict";
// Tests du bonus quotidien et des récupérations : deux demandes simultanées ne comptent qu'une fois, l'XP gagnée par un
// message pendant la réclamation n'est pas écrasée, une récupération n'est débitée qu'une fois, et les malus sont retirés
// à chaque Daily, cumulés à la récupération, et ne sont pas effacés par une demande concurrente.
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
const ServerRole = require(path.join(RACINE, "models", "serverRole.js"));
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
    if (attendu && typeof attendu === "object" && "$gte" in attendu) return Number(valeur) >= attendu.$gte;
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
// Pas de base ici : les rôles de niveau sont lus comme absents (une descente par malus ne bloque donc pas le test).
ServerRole.findOne = async () => null;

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

test("un malus plus grand que le Daily retire la différence du solde, et le montant stocké ne rétrécit pas", async () => {
  // Daily de 200 XP, malus de 250 : 50 XP sortent du solde (1 000 → 950). À 950 XP, le niveau 5 n'est plus atteint : il baisse à 3.
  fiche = nouvelleFiche({ malusDaily: 250, malusDuration: 3 });
  await daily.reclamerDailyXP(fauxInteraction([]), bot);
  assert.strictEqual(fiche.xp, 950, "200 XP gagnées, 250 XP de malus");
  assert.strictEqual(fiche.careerXP, 950, "le miroir suit le solde");
  assert.strictEqual(fiche.level, 3, "950 XP correspondent au niveau 3");
  assert.strictEqual(fiche.malusDaily, 250, "le montant du malus ne doit pas être réduit");
  assert.strictEqual(fiche.malusDuration, 2, "un Daily consomme une journée de malus");
});

test("le malus est retiré à chaque Daily jusqu'à la fin de sa durée", async () => {
  fiche = nouvelleFiche({ malusDaily: 50, malusDuration: 2 });
  const gains = [];
  for (let jour = 0; jour < 3; jour += 1) {
    const xpAvant = fiche.xp;
    fiche.lastDaily = new Date(Date.now() - 30 * HEURE);
    await daily.reclamerDailyXP(fauxInteraction([]), bot);
    gains.push(fiche.xp - xpAvant);
  }
  assert.deepStrictEqual(gains, [150, 150, 200], "50 XP retirés sur les deux premiers Daily, rien au troisième");
  assert.strictEqual(fiche.malusDuration, 0);
  assert.strictEqual(fiche.malusDaily, 0);
});

test("une récupération pendant un malus additionne les malus au lieu de remplacer celui en cours", async () => {
  fiche = nouvelleFiche({
    falconix: 3, consecutiveDaily: 0, lostConsecutiveDaily: 14,
    malusDaily: 20, malusDuration: 3,
    lastDaily: new Date(Date.now() - 100 * HEURE),
  });
  await daily.payerRecuperationFalconix(fauxInteraction([]));
  // Reste : 20 XP × 3 Daily = 60. Nouveau malus (série de 14 jours) : 33 XP × 2 Daily = 66. Total 126 XP sur 5 Daily.
  assert.strictEqual(fiche.malusDuration, 5, "les durées restante et nouvelle s'additionnent");
  assert.strictEqual(fiche.malusDaily, 26, "126 XP dus sur 5 Daily, arrondi au supérieur par Daily");
  assert.strictEqual(fiche.consecutiveDaily, 14);
  assert.strictEqual(fiche.lostConsecutiveDaily, 0);
  assert.strictEqual(fiche.falconix, 2, "un seul Falconix débité");
});

test("une série qui reprend ne peut plus être récupérée après coup", async () => {
  fiche = nouvelleFiche({ falconix: 3, consecutiveDaily: 3, lostConsecutiveDaily: 5, lastDaily: new Date(Date.now() - 30 * HEURE) });
  await daily.reclamerDailyXP(fauxInteraction([]), bot);
  assert.strictEqual(fiche.consecutiveDaily, 4, "la série continue");
  assert.strictEqual(fiche.lostConsecutiveDaily, 0, "le Daily manqué n'est plus récupérable");
  const falconixApres = fiche.falconix;
  const reponses = [];
  await daily.payerRecuperationFalconix(fauxInteraction(reponses));
  assert.strictEqual(fiche.consecutiveDaily, 4, "la récupération ne doit pas écraser la série en cours");
  assert.strictEqual(fiche.falconix, falconixApres, "aucun Falconix ne doit être débité");
  assert.ok(
    reponses.some((reponse) => typeof reponse.content === "string" && reponse.content.includes("pas manqué")),
    "la récupération doit être refusée",
  );
});

test("une récupération en XP est refusée si le solde change pendant la demande", async () => {
  fiche = nouvelleFiche({ xp: 5000, careerXP: 5000, lostConsecutiveDaily: 5, consecutiveDaily: 0, lastDaily: new Date(Date.now() - 100 * HEURE) });
  // Un message gagné pendant la demande change l'XP et le miroir careerXP, comme ajouterXp.
  actionApresLecture = () => { fiche.xp += 50; fiche.careerXP += 50; };
  const reponses = [];
  await daily.payerRecuperationCarriere(fauxInteraction(reponses));
  assert.strictEqual(fiche.xp, 5050, "le solde gagné pendant la demande ne doit pas être écrasé");
  assert.strictEqual(fiche.lostConsecutiveDaily, 5, "rien n'est récupéré");
  assert.strictEqual(fiche.consecutiveDaily, 0, "la série ne doit pas être restaurée");
  const refus = reponses.filter((reponse) => reponse.type === "editReply" && typeof reponse.content === "string");
  assert.strictEqual(refus.length, 1, "la demande doit être refusée");
});

test("un Falconix dépensé pendant la demande ne rend jamais le solde négatif", async () => {
  fiche = nouvelleFiche({ falconix: 1, consecutiveDaily: 0, lostConsecutiveDaily: 5, lastDaily: new Date(Date.now() - 100 * HEURE) });
  actionApresLecture = () => { fiche.falconix = 0; };
  const reponses = [];
  await daily.payerRecuperationFalconix(fauxInteraction(reponses));
  assert.strictEqual(fiche.falconix, 0, "le Falconix ne doit pas passer sous zéro");
  assert.strictEqual(fiche.lostConsecutiveDaily, 5, "la récupération doit être refusée");
  assert.strictEqual(fiche.consecutiveDaily, 0, "la série ne doit pas être restaurée");
  const refus = reponses.filter((reponse) => reponse.type === "editReply" && typeof reponse.content === "string");
  assert.strictEqual(refus.length, 1, "la demande doit être refusée");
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
