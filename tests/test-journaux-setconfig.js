"use strict";
// Tests des journaux réglables dans /setconfig (catégorie Log) : registre, coupure d'un journal, écran Log et son gestionnaire.
// Lancement : node tests/test-journaux-setconfig.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle sont remplacées par des faux pendant chaque test.
const assert = require("assert");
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

const journal = require(path.join(RACINE, "utils", "journal.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const { journaliserAchat } = require(path.join(RACINE, "utils", "journalBoutique.js"));
const { construireComposantsLog } = require(path.join(RACINE, "utils", "menuSetconfig.js"));
const { enregistrerJournaux } = require(path.join(RACINE, "interactions", "setconfigEcrans.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON_LOGS = "100000000000000003";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Un salon des logs : les envois sont notés.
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

function serveurFactice(salon) {
  return { id: ID_SERVEUR, channels: { cache: new Map([[ID_SALON_LOGS, salon]]) } };
}

// Les valeurs des options cochées (journaux actifs) d'un menu.
function optionsCochees(menu) {
  return menu.options.filter((option) => option.data.default).map((option) => option.data.value);
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("registre : clés uniques, libellés et descriptions qui tiennent dans Discord, 25 journaux au plus", () => {
  const cles = journal.JOURNAUX.map((item) => item.cle);
  assert.strictEqual(new Set(cles).size, cles.length);
  assert.ok(cles.length <= 25, `${cles.length} journaux`);
  for (const item of journal.JOURNAUX) {
    assert.ok(item.libelle.length > 0 && item.libelle.length <= 100, `libellé de ${item.cle}`);
    assert.ok(item.description.length > 0 && item.description.length <= 100, `description de ${item.cle}`);
    assert.ok(item.emoji, `emoji de ${item.cle}`);
  }
});

test("registre : sanctions, boutique, automod, erreurs et connexion font partie des journaux réglables", () => {
  for (const cle of ["sanctions", "boutique", "automod", "erreurs", "connexion"]) {
    assert.ok(journal.CLES_JOURNAUX.includes(cle), cle);
  }
});

test("journalActif : sans configuration ou sans coupure, tous les journaux restent actifs", () => {
  assert.strictEqual(journal.journalActif(undefined, "departs"), true);
  assert.strictEqual(journal.journalActif({}, "departs"), true);
  assert.strictEqual(journal.journalActif({ journauxDesactives: [] }, "departs"), true);
});

test("journalActif : seul le journal coupé devient inactif", () => {
  const configuration = { journauxDesactives: ["departs"] };
  assert.strictEqual(journal.journalActif(configuration, "departs"), false);
  assert.strictEqual(journal.journalActif(configuration, "sanctions"), true);
});

test("envoyerJournal : un journal coupé n'envoie rien, un journal actif envoie", async () => {
  const salon = salonFactice();
  const configuration = { logChannelID: ID_SALON_LOGS, journauxDesactives: ["sanctions"] };
  await avecFaux([[ServerConfig, "findOne", async () => configuration]], async () => {
    assert.strictEqual(await journal.envoyerJournal(serveurFactice(salon), { titre: "coupé" }, "sanctions"), false);
    assert.strictEqual(await journal.envoyerJournal(serveurFactice(salon), { titre: "actif" }, "departs"), true);
  });
  assert.strictEqual(salon.envois.length, 1);
  assert.deepStrictEqual(salon.envois[0], { embeds: [{ titre: "actif" }] });
});

test("journaliserAchat : un journal boutique coupé ne publie rien", async () => {
  const salon = salonFactice();
  const configuration = { logChannelID: ID_SALON_LOGS, journauxDesactives: ["boutique"] };
  const resultat = await avecFaux([[ServerConfig, "findOne", async () => configuration]], () =>
    journaliserAchat({ guild: serveurFactice(salon), membre: {}, article: {}, profil: {}, soldeAvant: 0, bilan: {} })
  );
  assert.strictEqual(resultat, false);
  assert.strictEqual(salon.envois.length, 0);
});

test("menu des journaux : une option par journal, cochée seulement si le journal est actif", () => {
  const [, ligneJournaux] = construireComposantsLog(true, ["departs", "boutique"]);
  const menu = ligneJournaux.components[0];
  assert.strictEqual(menu.options.length, journal.JOURNAUX.length);
  assert.strictEqual(menu.data.min_values, 0);
  assert.strictEqual(menu.data.max_values, journal.JOURNAUX.length);
  assert.deepStrictEqual(
    optionsCochees(menu),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "departs" && cle !== "boutique")
  );
});

test("écran Log : sans salon des logs, « Ajouter » est vert et « Réinitialiser » est grisé", () => {
  const [rangeeBoutons] = construireComposantsLog(false, []);
  const [boutonAjout, boutonReinitialiser] = rangeeBoutons.components;
  assert.strictEqual(boutonAjout.data.label, "𝐀jouter 𝐒alon");
  assert.strictEqual(boutonAjout.data.style, ButtonStyle.Success);
  assert.strictEqual(boutonReinitialiser.data.disabled, true);
});

test("/setconfig, Log : décocher un journal le coupe et redessine seulement les composants", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    guild: { id: ID_SERVEUR },
    values: journal.CLES_JOURNAUX.filter((cle) => cle !== "departs"),
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
  ], () => enregistrerJournaux(interaction));

  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: ["departs"] } }]);
  assert.strictEqual(reponse.embeds, undefined);
  assert.deepStrictEqual(
    optionsCochees(reponse.components[1].components[0]),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "departs")
  );
});

test("/setconfig, Log : tout décocher coupe tous les journaux", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    guild: { id: ID_SERVEUR },
    values: [],
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push(maj);
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: null })],
  ], () => enregistrerJournaux(interaction));

  assert.deepStrictEqual(appels, [{ journauxDesactives: journal.CLES_JOURNAUX.slice() }]);
  assert.deepStrictEqual(optionsCochees(reponse.components[1].components[0]), []);
  assert.strictEqual(reponse.components[0].components[0].data.label, "𝐀jouter 𝐒alon");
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
