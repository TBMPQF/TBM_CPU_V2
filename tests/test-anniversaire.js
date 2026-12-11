"use strict";
// Tests des anniversaires : date JJ/MM, jour courant à Paris, 29 février, annonce une seule fois par jour,
// membres partis, formulaire, suppression par bouton ou commande.
// Lancement : node tests/test-anniversaire.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { MessageFlags } = require("discord.js");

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

const Anniversaire = require(path.join(RACINE, "models", "anniversaire.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const { lireDateAnniversaire, dateDuJour, ciblesDuJour, estBissextile, annoncerAnniversaires } = require(path.join(RACINE, "utils", "anniversaire.js"));
const interactionsAnniversaire = require(path.join(RACINE, "interactions", "anniversaire.js"));
const commandeAnniversaire = require(path.join(RACINE, "commands", "animation", "anniversaire.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON = "100000000000000002";
const ID_MEMBRE = "100000000000000010";
const ID_AUTRE = "100000000000000011";
const ID_PARTI = "100000000000000012";

// Un mardi 1er mars 2026 (année non bissextile), à 11 h à Paris.
const PREMIER_MARS_2026 = Date.parse("2026-03-01T10:00:00Z");
const PREMIER_MARS_2028 = Date.parse("2028-03-01T10:00:00Z");

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Un salon d'annonces : les envois sont notés.
function salonFactice() {
  const salon = {
    id: ID_SALON,
    envois: [],
    send: async (contenu) => {
      salon.envois.push(contenu);
      return contenu;
    },
    messages: { fetch: async () => null },
  };
  return salon;
}

// Le serveur : seuls les membres de la liste existent, comme sur Discord.
function serveurFactice(membres) {
  return {
    id: ID_SERVEUR,
    members: {
      fetch: async (identifiant) => {
        if (!membres.includes(identifiant)) throw new Error("Unknown Member");
        return { id: identifiant };
      },
    },
  };
}

function botFactice(serveur, salon) {
  return {
    guilds: { cache: new Map([[ID_SERVEUR, serveur]]) },
    channels: { cache: new Map([[ID_SALON, salon]]), fetch: async () => null },
  };
}

// Une interaction : réponses notées dans l'ordre, avec leur genre.
function interactionFactice({ champs = {}, supprimer = null, identifiant = ID_MEMBRE } = {}) {
  const reponses = [];
  const noter = (genre) => async (contenu) => {
    reponses.push({ genre, contenu });
    return contenu;
  };
  const interaction = {
    reponses,
    guildId: ID_SERVEUR,
    user: { id: identifiant, username: "membre", tag: "membre#0001" },
    fields: { getTextInputValue: (nom) => champs[nom] ?? "" },
    options: { getBoolean: () => supprimer },
    reply: noter("reply"),
    editReply: noter("editReply"),
    update: noter("update"),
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

function contenusDe(interaction) {
  return interaction.reponses.map((reponse) => (typeof reponse.contenu === "string" ? reponse.contenu : (reponse.contenu?.content ?? "")));
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("date : JJ/MM acceptée, 29 février compris", () => {
  assert.deepStrictEqual(lireDateAnniversaire("12/03"), { jour: 12, mois: 3 });
  assert.deepStrictEqual(lireDateAnniversaire("1/3"), { jour: 1, mois: 3 });
  assert.deepStrictEqual(lireDateAnniversaire(" 29/02 "), { jour: 29, mois: 2 });
});

test("date : refus (jour qui n'existe pas, mois hors de 1 à 12, mauvais format)", () => {
  for (const texte of ["30/02", "31/04", "00/01", "12/13", "12-03", "", "abc", "2026", "12/03/2000"]) {
    assert.strictEqual(lireDateAnniversaire(texte), null, `« ${texte} » doit être refusée`);
  }
});

test("jour courant : Paris, pas UTC (23 h 30 UTC le 10 décembre, c'est le 11 à Paris)", () => {
  const jour = dateDuJour(Date.parse("2026-12-10T23:30:00Z"));
  assert.deepStrictEqual({ cle: jour.cle, jour: jour.jour, mois: jour.mois, annee: jour.annee }, { cle: "2026-12-11", jour: 11, mois: 12, annee: 2026 });
});

test("années bissextiles : règle du calendrier grégorien", () => {
  assert.strictEqual(estBissextile(2000), true);
  assert.strictEqual(estBissextile(2028), true);
  assert.strictEqual(estBissextile(1900), false);
  assert.strictEqual(estBissextile(2026), false);
});

test("jours fêtés : le 29 février est fêté le 1er mars les années sans 29 février", () => {
  assert.deepStrictEqual(ciblesDuJour({ jour: 1, mois: 3, annee: 2026 }), [{ jour: 1, mois: 3 }, { jour: 29, mois: 2 }]);
  assert.deepStrictEqual(ciblesDuJour({ jour: 1, mois: 3, annee: 2028 }), [{ jour: 1, mois: 3 }]);
  assert.deepStrictEqual(ciblesDuJour({ jour: 12, mois: 12, annee: 2026 }), [{ jour: 12, mois: 12 }]);
});

test("annonce : les anniversaires du jour sont publiés avec mention, puis marqués", async () => {
  const salon = salonFactice();
  const serveur = serveurFactice([ID_MEMBRE, ID_AUTRE]);
  const requetes = [];
  const reclamations = [];
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
    [Anniversaire, "find", async (filtre) => {
      requetes.push(filtre);
      return [{ _id: "a1", userId: ID_MEMBRE }, { _id: "a2", userId: ID_AUTRE }];
    }],
    [Anniversaire, "findOneAndUpdate", async (filtre, modification) => {
      reclamations.push({ filtre, modification });
      return { _id: filtre._id, userId: filtre._id === "a1" ? ID_MEMBRE : ID_AUTRE };
    }],
  ], () => annoncerAnniversaires(botFactice(serveur, salon), PREMIER_MARS_2026));
  assert.strictEqual(requetes[0].derniereAnnonce.$ne, "2026-03-01");
  assert.strictEqual(reclamations.length, 2);
  assert.deepStrictEqual(reclamations[0].filtre.derniereAnnonce, { $ne: "2026-03-01" });
  assert.deepStrictEqual(reclamations[0].modification, { $set: { derniereAnnonce: "2026-03-01" } });
  assert.strictEqual(salon.envois.length, 1);
  assert.ok(salon.envois[0].content.includes(`<@${ID_MEMBRE}>`));
  assert.ok(salon.envois[0].content.includes(`<@${ID_AUTRE}>`));
  assert.deepStrictEqual(salon.envois[0].allowedMentions, { users: [ID_MEMBRE, ID_AUTRE] });
});

test("annonce : un membre parti du serveur n'est pas fêté", async () => {
  const salon = salonFactice();
  const serveur = serveurFactice([ID_AUTRE]);
  let reclamations = 0;
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
    [Anniversaire, "find", async () => [{ _id: "a1", userId: ID_PARTI }]],
    [Anniversaire, "findOneAndUpdate", async () => { reclamations += 1; }],
  ], () => annoncerAnniversaires(botFactice(serveur, salon), PREMIER_MARS_2026));
  assert.strictEqual(reclamations, 0);
  assert.strictEqual(salon.envois.length, 0);
});

test("annonce : déjà fêté aujourd'hui (réclamation refusée) : aucun message", async () => {
  const salon = salonFactice();
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
    [Anniversaire, "find", async () => [{ _id: "a1", userId: ID_MEMBRE }]],
    [Anniversaire, "findOneAndUpdate", async () => null],
  ], () => annoncerAnniversaires(botFactice(serveurFactice([ID_MEMBRE]), salon), PREMIER_MARS_2026));
  assert.strictEqual(salon.envois.length, 0);
});

test("annonce : aucun salon d'annonces réglé : rien n'est cherché ni publié", async () => {
  const salon = salonFactice();
  let recherches = 0;
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [] })],
    [Anniversaire, "find", async () => { recherches += 1; return []; }],
  ], () => annoncerAnniversaires(botFactice(serveurFactice([ID_MEMBRE]), salon), PREMIER_MARS_2026));
  assert.strictEqual(recherches, 0);
  assert.strictEqual(salon.envois.length, 0);
});

test("annonce : le 1er mars d'une année sans 29 février, les nés le 29 février sont cherchés aussi", async () => {
  const filtres = [];
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
    [Anniversaire, "find", async (filtre) => { filtres.push(filtre); return []; }],
  ], () => annoncerAnniversaires(botFactice(serveurFactice([]), salonFactice()), PREMIER_MARS_2026));
  assert.deepStrictEqual(filtres[0].$or, [{ jour: 1, mois: 3 }, { jour: 29, mois: 2 }]);
});

test("annonce : le 1er mars d'une année bissextile, seul le 1er mars est cherché", async () => {
  const filtres = [];
  await avecFaux([
    [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
    [Anniversaire, "find", async (filtre) => { filtres.push(filtre); return []; }],
  ], () => annoncerAnniversaires(botFactice(serveurFactice([]), salonFactice()), PREMIER_MARS_2028));
  assert.deepStrictEqual(filtres[0].$or, [{ jour: 1, mois: 3 }]);
});

test("annonce : envoi raté : la réclamation est libérée pour que le passage suivant réessaie", async () => {
  const salonEnPanne = { id: ID_SALON, send: async () => { throw new Error("Discord 503"); } };
  const liberations = [];
  const erreurs = console.error;
  console.error = () => {};
  try {
    await avecFaux([
      [ServerConfig, "find", () => ({ limit: async () => [{ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON }] })],
      [Anniversaire, "find", async () => [{ _id: "a1", userId: ID_MEMBRE }]],
      [Anniversaire, "findOneAndUpdate", async (filtre) => ({ _id: filtre._id, userId: ID_MEMBRE })],
      [Anniversaire, "updateMany", async (filtre, modification) => { liberations.push({ filtre, modification }); }],
    ], () => annoncerAnniversaires(botFactice(serveurFactice([ID_MEMBRE]), salonEnPanne), PREMIER_MARS_2026));
  } finally {
    console.error = erreurs;
  }
  assert.strictEqual(liberations.length, 1);
  assert.deepStrictEqual(liberations[0].filtre, { _id: { $in: ["a1"] } });
  assert.deepStrictEqual(liberations[0].modification, { $set: { derniereAnnonce: null } });
});

test("annonce : un serveur en erreur n'empêche pas les autres serveurs d'être traités", async () => {
  const ID_SERVEUR_DEUX = "100000000000000003";
  const ID_SALON_DEUX = "100000000000000004";
  const salonEnPanne = { id: ID_SALON, send: async () => { throw new Error("Missing Permissions"); } };
  const salonDeux = salonFactice();
  salonDeux.id = ID_SALON_DEUX;
  const bot = {
    guilds: { cache: new Map([[ID_SERVEUR, serveurFactice([ID_MEMBRE])], [ID_SERVEUR_DEUX, { ...serveurFactice([ID_AUTRE]), id: ID_SERVEUR_DEUX }]]) },
    channels: { cache: new Map([[ID_SALON, salonEnPanne], [ID_SALON_DEUX, salonDeux]]), fetch: async () => null },
  };
  const erreurs = console.error;
  console.error = () => {};
  try {
    await avecFaux([
      [ServerConfig, "find", () => ({ limit: async () => [
        { serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON },
        { serverID: ID_SERVEUR_DEUX, AnnoucementChannelID: ID_SALON_DEUX },
      ] })],
      [Anniversaire, "find", async (filtre) => (filtre.guildId === ID_SERVEUR ? [{ _id: "a1", userId: ID_MEMBRE }] : [{ _id: "a2", userId: ID_AUTRE }])],
      [Anniversaire, "findOneAndUpdate", async (filtre) => ({ _id: filtre._id, userId: filtre._id === "a1" ? ID_MEMBRE : ID_AUTRE })],
      [Anniversaire, "updateMany", async () => {}],
    ], () => annoncerAnniversaires(bot, PREMIER_MARS_2026));
  } finally {
    console.error = erreurs;
  }
  assert.strictEqual(salonDeux.envois.length, 1);
  assert.ok(salonDeux.envois[0].content.includes(`<@${ID_AUTRE}>`));
});

test("formulaire : la fenêtre demande la date JJ/MM", async () => {
  const interaction = interactionFactice();
  await interactionsAnniversaire.ouvrirFormulaireAnniversaire(interaction);
  const json = interaction.reponses[0].contenu.toJSON();
  assert.strictEqual(json.custom_id, "ANNIVERSAIRE_MODAL");
  assert.deepStrictEqual(json.components.map((libelle) => libelle.label), ["Date (JJ/MM)"]);
});

test("enregistrement : date invalide : refus, rien n'est écrit", async () => {
  const interaction = interactionFactice({ champs: { date: "31/04" } });
  let ecritures = 0;
  await avecFaux([[Anniversaire, "findOneAndUpdate", async () => { ecritures += 1; }]], () => interactionsAnniversaire.enregistrerAnniversaire(interaction));
  assert.strictEqual(ecritures, 0);
  assert.ok(contenusDe(interaction).some((texte) => /Date invalide/.test(texte)));
});

test("enregistrement valide : date gardée par serveur et membre, bouton de suppression proposé", async () => {
  const interaction = interactionFactice({ champs: { date: "12/03" } });
  const ecritures = [];
  await avecFaux([
    [Anniversaire, "findOneAndUpdate", async (filtre, modification, options) => { ecritures.push({ filtre, modification, options }); return null; }],
    [ServerConfig, "findOne", async () => ({ serverID: ID_SERVEUR, AnnoucementChannelID: ID_SALON })],
  ], () => interactionsAnniversaire.enregistrerAnniversaire(interaction));
  assert.deepStrictEqual(ecritures[0].filtre, { guildId: ID_SERVEUR, userId: ID_MEMBRE });
  assert.deepStrictEqual(ecritures[0].modification, { $set: { jour: 12, mois: 3 } });
  assert.strictEqual(ecritures[0].options.upsert, true);
  const reponse = interaction.reponses.find((reponse) => reponse.genre === "editReply");
  assert.ok(reponse.contenu.content.includes("12 mars"));
  assert.ok(!reponse.contenu.content.includes("Aucun salon"));
  assert.strictEqual(reponse.contenu.components[0].toJSON().components[0].custom_id, "ANNIVERSAIRE_SUPPRIMER");
});

test("enregistrement sans salon d'annonces réglé : la personne est prévenue", async () => {
  const interaction = interactionFactice({ champs: { date: "12/03" } });
  await avecFaux([
    [Anniversaire, "findOneAndUpdate", async () => null],
    [ServerConfig, "findOne", async () => ({ serverID: ID_SERVEUR, AnnoucementChannelID: null })],
  ], () => interactionsAnniversaire.enregistrerAnniversaire(interaction));
  const reponse = interaction.reponses.find((reponse) => reponse.genre === "editReply");
  assert.ok(reponse.contenu.content.includes("Aucun salon d'annonces"));
});

test("suppression par le bouton : seul l'anniversaire de cette personne sur ce serveur part", async () => {
  const interaction = interactionFactice();
  const suppressions = [];
  await avecFaux([[Anniversaire, "deleteOne", async (filtre) => { suppressions.push(filtre); }]], () => interactionsAnniversaire.supprimerAnniversaire(interaction));
  assert.deepStrictEqual(suppressions[0], { guildId: ID_SERVEUR, userId: ID_MEMBRE });
  assert.ok(contenusDe(interaction).some((texte) => /supprimé/.test(texte)));
});

test("/anniversaire sans option : la fenêtre s'ouvre", async () => {
  const interaction = interactionFactice();
  await commandeAnniversaire.execute(interaction);
  assert.strictEqual(interaction.reponses[0].genre, "showModal");
});

test("/anniversaire supprimer:vrai : suppression directe, sans fenêtre", async () => {
  const interaction = interactionFactice({ supprimer: true });
  const suppressions = [];
  await avecFaux([[Anniversaire, "deleteOne", async (filtre) => { suppressions.push(filtre); }]], () => commandeAnniversaire.execute(interaction));
  assert.deepStrictEqual(suppressions[0], { guildId: ID_SERVEUR, userId: ID_MEMBRE });
  assert.strictEqual(interaction.reponses.some((reponse) => reponse.genre === "showModal"), false);
  assert.strictEqual(interaction.reponses[0].contenu.flags, MessageFlags.Ephemeral);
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
