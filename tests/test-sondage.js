"use strict";
// Tests des sondages : réponses lues dans la fenêtre, décompte et résultat, embed et boutons, formulaire,
// vote (ajout, retrait, changement, refus) et clôture automatique avec annonce du résultat.
// Lancement : node tests/test-sondage.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle Sondage sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { PermissionFlagsBits } = require("discord.js");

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

const Sondage = require(path.join(RACINE, "models", "sondage.js"));
const { lireOptions, decompterVotes, resumeResultat, embedSondage, composantsSondage, terminerSondagesEchus } = require(path.join(RACINE, "utils", "sondage.js"));
const interactionsSondage = require(path.join(RACINE, "interactions", "sondage.js"));
const commandeSondage = require(path.join(RACINE, "commands", "animation", "sondage.js"));

const HEURE = 60 * 60 * 1000;
const ID_SERVEUR = "100000000000000001";
const ID_SALON = "100000000000000002";
const ID_MESSAGE = "100000000000000003";
const ID_MEMBRE = "100000000000000010";
const ID_AUTRE = "100000000000000011";
const DROIT_GERER = [PermissionFlagsBits.ManageMessages];
const DANS_UNE_HEURE = new Date(Date.now() + HEURE);
const IL_Y_A_UNE_HEURE = new Date(Date.now() - HEURE);

const CHAMPS_VALIDES = { question: "Ce soir ?", reponses: "Oui\nNon", duree: "24h" };

// Un sondage tel que la base le renvoie : les votes sont une Map, comme chez Mongoose.
function sondageFactice(surcharge = {}) {
  return {
    _id: "sondage-1",
    messageId: ID_MESSAGE,
    channelId: ID_SALON,
    guildId: ID_SERVEUR,
    auteurId: ID_MEMBRE,
    question: "Ce soir ?",
    options: ["Oui", "Non"],
    finAt: DANS_UNE_HEURE,
    votes: new Map(),
    termine: false,
    ...surcharge,
  };
}

function messageFactice() {
  const message = {
    id: ID_MESSAGE,
    editions: [],
    supprime: false,
    edit: async (contenu) => {
      message.editions.push(contenu);
      return message;
    },
    delete: async () => {
      message.supprime = true;
    },
  };
  return message;
}

function salonFactice(message = messageFactice()) {
  const salon = {
    id: ID_SALON,
    envois: [],
    send: async (contenu) => {
      salon.envois.push(contenu);
      return message;
    },
    messages: { fetch: async () => message },
  };
  return salon;
}

// Une interaction : les réponses sont notées dans l'ordre, avec leur genre.
function interactionFactice({ droits = [], champs = {}, message = messageFactice(), identifiant = ID_MEMBRE, customId = "" } = {}) {
  const reponses = [];
  const noter = (genre) => async (contenu) => {
    reponses.push({ genre, contenu });
    return contenu;
  };
  const interaction = {
    customId,
    reponses,
    user: { id: identifiant, username: "membre", tag: "membre#0001" },
    guildId: ID_SERVEUR,
    memberPermissions: { has: (droit) => droits.includes(droit) },
    channel: salonFactice(message),
    message,
    fields: { getTextInputValue: (nom) => champs[nom] ?? "" },
    reply: noter("reply"),
    update: noter("update"),
    followUp: noter("followUp"),
    editReply: noter("editReply"),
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

function derniereReponse(interaction) {
  return interaction.reponses[interaction.reponses.length - 1];
}

function botFactice(salon) {
  return { channels: { cache: new Map([[ID_SALON, salon]]), fetch: async () => null } };
}

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("réponses : 2 à 5 lignes, espaces et lignes vides ignorés", () => {
  assert.deepStrictEqual(lireOptions(" Oui \n\nNon\n"), ["Oui", "Non"]);
  assert.deepStrictEqual(lireOptions("A\nB\nC\nD\nE"), ["A", "B", "C", "D", "E"]);
});

test("réponses : refus (une seule, plus de 5, doublon sans tenir compte de la casse, plus de 80 caractères)", () => {
  assert.strictEqual(lireOptions("Seule"), null);
  assert.strictEqual(lireOptions("A\nB\nC\nD\nE\nF"), null);
  assert.strictEqual(lireOptions("Oui\noui"), null);
  assert.strictEqual(lireOptions(`A\n${"x".repeat(81)}`), null);
});

test("décompte : votes par réponse, vote hors de la liste ignoré", () => {
  const sondage = sondageFactice({
    options: ["A", "B", "C"],
    votes: new Map([["u1", 0], ["u2", 0], ["u3", 1], ["u4", 9], ["u5", "x"]]),
  });
  const { compte, total, enTete } = decompterVotes(sondage);
  assert.deepStrictEqual(compte, [2, 1, 0]);
  assert.strictEqual(total, 3);
  assert.deepStrictEqual(enTete, [0]);
});

test("décompte : égalité au sommet, et aucun vote", () => {
  assert.deepStrictEqual(decompterVotes(sondageFactice({ votes: new Map([["u1", 0], ["u2", 1]]) })).enTete, [0, 1]);
  assert.deepStrictEqual(decompterVotes(sondageFactice()).enTete, []);
});

test("résultat : gagnant, égalité ou aucun vote", () => {
  assert.strictEqual(resumeResultat(sondageFactice({ votes: new Map([["u1", 0], ["u2", 0]]) })), "**Oui** (2 votes)");
  assert.strictEqual(resumeResultat(sondageFactice({ votes: new Map([["u1", 0], ["u2", 1]]) })), "égalité entre **Oui** et **Non**");
  assert.strictEqual(resumeResultat(sondageFactice()), "aucun vote");
});

test("embed actif : question, barres, votants et fin, sans résultat", () => {
  const embed = embedSondage(sondageFactice({ votes: new Map([["u1", 0], ["u2", 0]]) })).toJSON();
  assert.ok(embed.title.includes("ondage"));
  assert.ok(embed.description.includes("Ce soir ?"));
  const champs = Object.fromEntries(embed.fields.map((champ) => [champ.name, champ.value]));
  assert.ok(champs["1. Oui"].includes("█"));
  assert.ok(champs["1. Oui"].includes("2 votes (100 %)"));
  assert.ok(champs["2. Non"].includes("0 vote (0 %)"));
  assert.strictEqual(champs["Votants"], "2");
  assert.match(champs["Fin"], /<t:\d+:f> \(<t:\d+:R>\)/);
  assert.strictEqual(champs["Résultat"], undefined);
});

test("embed terminé : résultat et réponse gagnante marquée", () => {
  const embed = embedSondage(sondageFactice({ termine: true, votes: new Map([["u1", 1]]) })).toJSON();
  assert.ok(embed.title.includes("terminé"));
  const champs = Object.fromEntries(embed.fields.map((champ) => [champ.name, champ.value]));
  assert.ok(Object.keys(champs).includes("2. Non 🏆"));
  assert.strictEqual(champs["Résultat"], "**Non** (1 vote)");
});

test("boutons : un par réponse, désactivés à la clôture", () => {
  const actif = composantsSondage(sondageFactice()).map((rangee) => rangee.toJSON())[0].components;
  assert.deepStrictEqual(actif.map((bouton) => bouton.custom_id), ["SONDAGE_VOTER_0", "SONDAGE_VOTER_1"]);
  assert.ok(actif.every((bouton) => !bouton.disabled));
  const termine = composantsSondage(sondageFactice({ termine: true })).map((rangee) => rangee.toJSON())[0].components;
  assert.ok(termine.every((bouton) => bouton.disabled === true));
});

test("/sondage : la modale propose question, réponses et durée (24h par défaut)", async () => {
  const interaction = interactionFactice({ droits: DROIT_GERER });
  await commandeSondage.execute(interaction);
  const fenetre = derniereReponse(interaction);
  assert.strictEqual(fenetre.genre, "showModal");
  const json = fenetre.contenu.toJSON();
  assert.strictEqual(json.custom_id, "SONDAGE_CREER_MODAL");
  assert.deepStrictEqual(json.components.map((libelle) => libelle.label), ["Question", "Réponses", "Durée"]);
  assert.strictEqual(json.components[2].component.value, "24h");
});

test("/sondage sans droit de gérer les messages : refus, aucune fenêtre", async () => {
  const interaction = interactionFactice({ droits: [] });
  await commandeSondage.execute(interaction);
  assert.strictEqual(interaction.reponses.some((reponse) => reponse.genre === "showModal"), false);
  assert.ok(contenusDe(interaction).some((texte) => /pas le droit/.test(texte)));
});

test("création : question vide, réponses invalides ou durée invalide : rien n'est créé", async () => {
  const cas = [
    { ...CHAMPS_VALIDES, question: "  " },
    { ...CHAMPS_VALIDES, reponses: "Seule" },
    { ...CHAMPS_VALIDES, duree: "abc" },
  ];
  for (const champs of cas) {
    const interaction = interactionFactice({ droits: DROIT_GERER, champs });
    let creations = 0;
    await avecFaux([[Sondage, "create", async () => { creations += 1; }]], () => interactionsSondage.creerSondage(interaction));
    assert.strictEqual(creations, 0);
    assert.strictEqual(interaction.channel.envois.length, 0);
    assert.ok(contenusDe(interaction).some((texte) => /vide|entre 2 et 5|Durée invalide/.test(texte)));
  }
});

test("création valide : sondage publié, enregistré avec ses réponses et sa fin, puis confirmé", async () => {
  const interaction = interactionFactice({ droits: DROIT_GERER, champs: CHAMPS_VALIDES });
  const crees = [];
  await avecFaux([[Sondage, "create", async (document) => { crees.push(document); return document; }]], () => interactionsSondage.creerSondage(interaction));
  assert.strictEqual(interaction.channel.envois.length, 1);
  assert.strictEqual(crees[0].messageId, ID_MESSAGE);
  assert.strictEqual(crees[0].question, "Ce soir ?");
  assert.deepStrictEqual(crees[0].options, ["Oui", "Non"]);
  assert.ok(crees[0].finAt.getTime() > Date.now() + 23 * HEURE);
  assert.ok(contenusDe(interaction).some((texte) => /Sondage publié/.test(texte)));
});

test("création : si l'enregistrement échoue, le message publié est retiré et l'erreur signalée", async () => {
  const message = messageFactice();
  const interaction = interactionFactice({ droits: DROIT_GERER, champs: CHAMPS_VALIDES, message });
  await avecFaux([[Sondage, "create", async () => { throw new Error("base indisponible"); }]], () => interactionsSondage.creerSondage(interaction));
  assert.strictEqual(message.supprime, true);
  assert.ok(contenusDe(interaction).some((texte) => /erreur/i.test(texte)));
});

test("vote : un premier clic enregistre le choix ($set), met le message à jour et confirme", async () => {
  const interaction = interactionFactice({ customId: "SONDAGE_VOTER_1" });
  const filtres = [];
  const modifications = [];
  await avecFaux([
    [Sondage, "findOne", async () => sondageFactice()],
    [Sondage, "findOneAndUpdate", async (filtre, modification) => {
      filtres.push(filtre);
      modifications.push(modification);
      return sondageFactice({ votes: new Map([[ID_MEMBRE, 1]]) });
    }],
  ], () => interactionsSondage.voterSondage(interaction));
  assert.deepStrictEqual(modifications[0], { $set: { [`votes.${ID_MEMBRE}`]: 1 } });
  assert.strictEqual(filtres[0].termine, false);
  assert.ok(filtres[0].finAt.$gt instanceof Date);
  assert.ok(interaction.reponses.some((reponse) => reponse.genre === "update"));
  assert.ok(contenusDe(interaction).some((texte) => /est enregistré/.test(texte) && texte.includes("Non")));
});

test("vote : un second clic sur la même réponse retire le vote ($unset)", async () => {
  const interaction = interactionFactice({ customId: "SONDAGE_VOTER_1" });
  const modifications = [];
  await avecFaux([
    [Sondage, "findOne", async () => sondageFactice({ votes: new Map([[ID_MEMBRE, 1]]) })],
    [Sondage, "findOneAndUpdate", async (filtre, modification) => {
      modifications.push(modification);
      return sondageFactice();
    }],
  ], () => interactionsSondage.voterSondage(interaction));
  assert.deepStrictEqual(modifications[0], { $unset: { [`votes.${ID_MEMBRE}`]: "" } });
  assert.ok(contenusDe(interaction).some((texte) => /est retiré/.test(texte)));
});

test("vote : changer de réponse remplace le choix ($set)", async () => {
  const interaction = interactionFactice({ customId: "SONDAGE_VOTER_1" });
  const modifications = [];
  await avecFaux([
    [Sondage, "findOne", async () => sondageFactice({ votes: new Map([[ID_MEMBRE, 0]]) })],
    [Sondage, "findOneAndUpdate", async (filtre, modification) => {
      modifications.push(modification);
      return sondageFactice({ votes: new Map([[ID_MEMBRE, 1]]) });
    }],
  ], () => interactionsSondage.voterSondage(interaction));
  assert.deepStrictEqual(modifications[0], { $set: { [`votes.${ID_MEMBRE}`]: 1 } });
});

test("vote : indice hors de la liste : refus, aucune écriture", async () => {
  const interaction = interactionFactice({ customId: "SONDAGE_VOTER_7" });
  let ecritures = 0;
  await avecFaux([
    [Sondage, "findOne", async () => sondageFactice()],
    [Sondage, "findOneAndUpdate", async () => { ecritures += 1; }],
  ], () => interactionsSondage.voterSondage(interaction));
  assert.strictEqual(ecritures, 0);
  assert.ok(contenusDe(interaction).some((texte) => /terminé/.test(texte)));
});

test("vote : sondage clos ou échu : refus, aucune écriture", async () => {
  for (const sondage of [sondageFactice({ termine: true }), sondageFactice({ finAt: IL_Y_A_UNE_HEURE })]) {
    const interaction = interactionFactice({ customId: "SONDAGE_VOTER_0" });
    let ecritures = 0;
    await avecFaux([
      [Sondage, "findOne", async () => sondage],
      [Sondage, "findOneAndUpdate", async () => { ecritures += 1; }],
    ], () => interactionsSondage.voterSondage(interaction));
    assert.strictEqual(ecritures, 0);
    assert.ok(contenusDe(interaction).some((texte) => /terminé/.test(texte)));
  }
});

test("vote : vote arrivé après la clôture (mise à jour refusée) : refus, message non modifié", async () => {
  const interaction = interactionFactice({ customId: "SONDAGE_VOTER_0" });
  await avecFaux([
    [Sondage, "findOne", async () => sondageFactice()],
    [Sondage, "findOneAndUpdate", async () => null],
  ], () => interactionsSondage.voterSondage(interaction));
  assert.strictEqual(interaction.reponses.some((reponse) => reponse.genre === "update"), false);
  assert.ok(contenusDe(interaction).some((texte) => /terminé/.test(texte)));
});

test("fin : sondage échu clôturé, résultat annoncé et message mis à jour", async () => {
  const message = messageFactice();
  const salon = salonFactice(message);
  const echus = [sondageFactice({ finAt: IL_Y_A_UNE_HEURE, votes: new Map([[ID_MEMBRE, 1], [ID_AUTRE, 1]]) })];
  const reclamations = [];
  await avecFaux([
    [Sondage, "find", () => ({ limit: async () => echus })],
    [Sondage, "findOneAndUpdate", async (filtre) => {
      reclamations.push(filtre);
      return { ...echus[0], termine: true };
    }],
  ], () => terminerSondagesEchus(botFactice(salon), Date.now()));
  assert.strictEqual(reclamations.length, 1);
  assert.strictEqual(reclamations[0].termine, false);
  assert.strictEqual(salon.envois.length, 1);
  // « Résultat » est mis en gras par enGras : on vérifie la partie stable de l'annonce.
  assert.ok(salon.envois[0].content.includes("du sondage « Ce soir ? »"));
  assert.ok(salon.envois[0].content.includes("**Non** (2 votes)"));
  assert.strictEqual(message.editions.length, 1);
  assert.ok(message.editions[0].embeds[0].data.fields.some((champ) => champ.name === "Résultat"));
});

test("fin : sondage déjà clôturé par un autre passage : aucune annonce", async () => {
  const salon = salonFactice();
  await avecFaux([
    [Sondage, "find", () => ({ limit: async () => [sondageFactice({ finAt: IL_Y_A_UNE_HEURE })] })],
    [Sondage, "findOneAndUpdate", async () => null],
  ], () => terminerSondagesEchus(botFactice(salon), Date.now()));
  assert.strictEqual(salon.envois.length, 0);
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
