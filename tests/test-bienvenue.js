"use strict";
// Tests de la carte de bienvenue : PNG aux bonnes dimensions, avatar dessiné, avatar absent ou cassé,
// pseudo trop long, et message d'arrivée avec la carte en image jointe, ou sans elle si le rendu échoue.
// Lancement : node tests/test-bienvenue.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { createCanvas, loadImage } = require("@napi-rs/canvas");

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

const carte = require(path.join(RACINE, "utils", "carteBienvenue.js"));
const moderation = require(path.join(RACINE, "utils", "moderation.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const User = require(path.join(RACINE, "models", "experience.js"));
// L'anti-raid lit la base : il est remplacé pour laisser passer tous les membres. Il doit l'être avant le chargement de l'événement.
moderation.traiterArriveeAntiRaid = async () => false;
const bienvenue = require(path.join(RACINE, "Events", "guildMemberAdd.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON_BIENVENUE = "100000000000000002";
const ID_MEMBRE = "100000000000000010";
const SIGNATURE_PNG = "89504e470d0a1a0a";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Signature PNG et dimensions, lues dans l'en-tête IHDR.
function dimensionsPng(tampon) {
  return { signature: tampon.subarray(0, 8).toString("hex"), largeur: tampon.readUInt32BE(16), hauteur: tampon.readUInt32BE(20) };
}

function membreFactice() {
  return {
    id: ID_MEMBRE,
    displayName: "Ben",
    user: { id: ID_MEMBRE, username: "ben", displayAvatarURL: () => "https://cdn.exemple.test/avatar.png" },
    roles: { add: async () => {} },
    guild: {
      id: ID_SERVEUR,
      name: "TBM",
      memberCount: 42,
      roles: { cache: new Map(), fetch: async () => null },
      channels: { cache: new Map() },
    },
  };
}

// Un salon de bienvenue : les envois sont notés.
function salonFactice() {
  const salon = {
    envois: [],
    send: async (envoi) => {
      salon.envois.push(envoi);
      return envoi;
    },
  };
  return salon;
}

function botAvecSalon(salon) {
  return { channels: { cache: new Map([[ID_SALON_BIENVENUE, salon]]) } };
}

const configFactice = {
  serverID: ID_SERVEUR,
  welcomeChannelID: ID_SALON_BIENVENUE,
  reglementChannelID: null,
  roleChannelID: null,
  roleWelcomeID: null,
  roleWelcomeName: null,
};

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("rang : « 1er », « 42e », espace pour les milliers", () => {
  assert.strictEqual(carte.rang(1), "1er");
  assert.strictEqual(carte.rang(42), "42e");
  assert.strictEqual(carte.rang(1234), "1 234e");
  assert.strictEqual(carte.rang(1000000), "1 000 000e");
});

test("carte : PNG de 1000 × 400, sans avatar (disque uni)", async () => {
  const png = await carte.dessinerCarteBienvenue({ pseudo: "ben", nomServeur: "TBM", numeroMembre: 42, avatar: null });
  assert.deepStrictEqual(dimensionsPng(png), { signature: SIGNATURE_PNG, largeur: 1000, hauteur: 400 });
});

test("carte : pseudo et nom de serveur très longs : tronqués, carte tout de même produite", async () => {
  const png = await carte.dessinerCarteBienvenue({ pseudo: "x".repeat(300), nomServeur: "Serveur ".repeat(40), numeroMembre: 1, avatar: null });
  assert.deepStrictEqual(dimensionsPng(png), { signature: SIGNATURE_PNG, largeur: 1000, hauteur: 400 });
});

test("carte : l'avatar fourni est dessiné dans le disque (pixel central à sa couleur)", async () => {
  const avatarRouge = createCanvas(64, 64);
  const contexte = avatarRouge.getContext("2d");
  contexte.fillStyle = "#ff0000";
  contexte.fillRect(0, 0, 64, 64);
  const png = await carte.dessinerCarteBienvenue({
    pseudo: "ben", nomServeur: "TBM", numeroMembre: 42, avatar: avatarRouge.toBuffer("image/png"),
  });
  const relecture = createCanvas(1000, 400).getContext("2d");
  relecture.drawImage(await loadImage(png), 0, 0);
  const [r, g, b] = relecture.getImageData(230, 200, 1, 1).data;
  assert.ok(r > 200 && g < 60 && b < 60, `pixel central attendu rouge, reçu ${r},${g},${b}`);
});

test("carte : sans avatar, le centre du disque garde la couleur de remplacement", async () => {
  const png = await carte.dessinerCarteBienvenue({ pseudo: "ben", nomServeur: "TBM", numeroMembre: 42, avatar: null });
  const relecture = createCanvas(1000, 400).getContext("2d");
  relecture.drawImage(await loadImage(png), 0, 0);
  const [r, g, b] = relecture.getImageData(230, 200, 1, 1).data;
  assert.ok(r < 60 && g < 80 && b > 80, `pixel central attendu bleu nuit, reçu ${r},${g},${b}`);
});

test("carte : avatar qui ne se charge pas : la carte est tout de même dessinée", async () => {
  const png = await carte.dessinerCarteBienvenue({ pseudo: "ben", nomServeur: "TBM", numeroMembre: 42, avatar: "/chemin/qui/n-existe/pas.png" });
  assert.deepStrictEqual(dimensionsPng(png), { signature: SIGNATURE_PNG, largeur: 1000, hauteur: 400 });
});

test("arrivée : la carte part en image jointe et l'embed l'affiche", async () => {
  const salon = salonFactice();
  const dessins = [];
  await avecFaux([
    [ServerConfig, "findOne", async () => configFactice],
    [User, "findOne", async () => ({})],
    [carte, "dessinerCarteBienvenue", async (options) => {
      dessins.push(options);
      return Buffer.from(SIGNATURE_PNG, "hex");
    }],
  ], () => bienvenue.execute(membreFactice(), botAvecSalon(salon)));

  assert.strictEqual(salon.envois.length, 1);
  const envoi = salon.envois[0];
  assert.strictEqual(envoi.files.length, 1);
  assert.strictEqual(envoi.files[0].name, "bienvenue.png");
  assert.strictEqual(envoi.embeds[0].data.image.url, "attachment://bienvenue.png");
  assert.deepStrictEqual(dessins[0], {
    pseudo: "Ben",
    nomServeur: "TBM",
    numeroMembre: 42,
    avatar: "https://cdn.exemple.test/avatar.png",
  });
});

test("arrivée : si la carte ne se dessine pas, le message part quand même, sans image", async () => {
  const salon = salonFactice();
  const erreurs = console.error;
  console.error = () => {};
  try {
    await avecFaux([
      [ServerConfig, "findOne", async () => configFactice],
      [User, "findOne", async () => ({})],
      [carte, "dessinerCarteBienvenue", async () => {
        throw new Error("rendu impossible");
      }],
    ], () => bienvenue.execute(membreFactice(), botAvecSalon(salon)));
  } finally {
    console.error = erreurs;
  }

  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(salon.envois[0].files, undefined);
  assert.strictEqual(salon.envois[0].embeds[0].data.image, undefined);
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
