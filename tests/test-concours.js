"use strict";
// Tests des concours : durée et gagnants lus dans la fenêtre, tirage au sort, embed et boutons, formulaire,
// participation (rôle requis, bascule, fin), relance du tirage et fin automatique.
// Lancement : node tests/test-concours.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle Concours sont remplacées par des faux pendant chaque test.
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

const Concours = require(path.join(RACINE, "models", "concours.js"));
const { lireDuree, lireNombreGagnants, tirerGagnants, embedConcours, composantsConcours, terminerConcoursEchus } = require(path.join(RACINE, "utils", "concours.js"));
const interactionsConcours = require(path.join(RACINE, "interactions", "concours.js"));
const commandeConcours = require(path.join(RACINE, "commands", "animation", "concours.js"));

const MINUTE = 60 * 1000;
const HEURE = 60 * MINUTE;
const JOUR = 24 * HEURE;

const ID_SERVEUR = "100000000000000001";
const ID_SALON = "100000000000000002";
const ID_MESSAGE = "100000000000000003";
const ID_ROLE = "100000000000000005";
const ID_MEMBRE = "100000000000000010";
const ID_AUTRE = "100000000000000011";
const DROIT_GERER = [PermissionFlagsBits.ManageMessages];
const DANS_UNE_HEURE = new Date(Date.now() + HEURE);
const IL_Y_A_UNE_HEURE = new Date(Date.now() - HEURE);

const CHAMPS_VALIDES = { titre: "Skin rare", lot: "Un skin au choix", duree: "2h", gagnants: "2" };

// Un concours tel que la base le renvoie (champs utiles seulement).
function concoursFactice(surcharge = {}) {
  return {
    _id: "concours-1",
    messageId: ID_MESSAGE,
    channelId: ID_SALON,
    guildId: ID_SERVEUR,
    auteurId: ID_MEMBRE,
    titre: "Skin rare",
    lot: "Un skin au choix",
    roleRequisId: null,
    nombreGagnants: 1,
    finAt: DANS_UNE_HEURE,
    participants: [],
    termine: false,
    gagnants: [],
    tirages: 0,
    ...surcharge,
  };
}

// Le message du concours : ses éditions et sa suppression sont notées.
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

// Le salon : les envois sont notés, et le message du concours est retrouvé par son identifiant.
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

// Une interaction : les réponses (reply, update, followUp, editReply, showModal, deferReply) sont notées dans l'ordre.
function interactionFactice({ droits = [], champs = {}, roles = null, membreRoles = [], message = messageFactice() } = {}) {
  const reponses = [];
  const noter = (genre) => async (contenu) => {
    reponses.push({ genre, contenu });
    return contenu;
  };
  const cacheRoles = new Map(membreRoles.map((identifiant) => [identifiant, { id: identifiant }]));
  const interaction = {
    reponses,
    user: { id: ID_MEMBRE, username: "membre", tag: "membre#0001" },
    guildId: ID_SERVEUR,
    guild: { id: ID_SERVEUR, members: { fetch: async () => ({ roles: { cache: cacheRoles } }) } },
    member: { roles: { cache: cacheRoles } },
    memberPermissions: { has: (droit) => droits.includes(droit) },
    channel: salonFactice(message),
    message,
    fields: {
      getTextInputValue: (identifiant) => champs[identifiant] ?? "",
      getSelectedRoles: () => roles,
    },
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

// Les textes envoyés par l'interaction, qu'ils soient une chaîne ou un objet { content }.
function contenusDe(interaction) {
  return interaction.reponses.map((reponse) => (typeof reponse.contenu === "string" ? reponse.contenu : (reponse.contenu?.content ?? "")));
}

function derniereReponse(interaction) {
  return interaction.reponses[interaction.reponses.length - 1];
}

// Le bot : seuls les salons du cache existent, comme dans le test des tâches.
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

// Le tirage est déterministe avec un hasard constant : seul l'ensemble des gagnants compte dans les assertions.
const hasardConstant = () => 0;

test("durée : formats acceptés (minutes, heures, jours, combinés)", () => {
  assert.strictEqual(lireDuree("30min"), 30 * MINUTE);
  assert.strictEqual(lireDuree("2h"), 2 * HEURE);
  assert.strictEqual(lireDuree("1j 12h"), 36 * HEURE);
  assert.strictEqual(lireDuree("1j12h"), 36 * HEURE);
  assert.strictEqual(lireDuree("90 minutes"), 90 * MINUTE);
  assert.strictEqual(lireDuree("30j"), 30 * JOUR);
});

test("durée : refus (vide, sans unité, zéro, plus de 30 jours, texte)", () => {
  for (const texte of ["", "45", "0min", "31j", "abc", "2 semaines"]) {
    assert.strictEqual(lireDuree(texte), null, `« ${texte} » doit être refusé`);
  }
});

test("gagnants : un nombre de 1 à 10 seulement", () => {
  assert.strictEqual(lireNombreGagnants("1"), 1);
  assert.strictEqual(lireNombreGagnants(" 10 "), 10);
  for (const texte of ["0", "11", "deux", "", "-1"]) {
    assert.strictEqual(lireNombreGagnants(texte), null, `« ${texte} » doit être refusé`);
  }
});

test("tirage : sans doublon et dans la limite demandée", () => {
  const gagnants = tirerGagnants(["a", "b", "a", "c"], 2, { hasard: hasardConstant });
  assert.strictEqual(gagnants.length, 2);
  assert.strictEqual(new Set(gagnants).size, 2);
  assert.ok(gagnants.every((identifiant) => ["a", "b", "c"].includes(identifiant)));
});

test("tirage : les gagnants précédents ne reviennent qu'à défaut d'autres participants", () => {
  assert.deepStrictEqual([...tirerGagnants(["a", "b", "c"], 2, { exclus: ["a"] })].sort(), ["b", "c"]);
  assert.deepStrictEqual([...tirerGagnants(["a", "b"], 2, { exclus: ["a", "b"] })].sort(), ["a", "b"]);
});

test("tirage : plus de gagnants demandés que de participants, ou aucun participant", () => {
  assert.deepStrictEqual(tirerGagnants(["a", "a", "b"], 5).sort(), ["a", "b"]);
  assert.deepStrictEqual(tirerGagnants([], 3), []);
});

test("embed actif : fin, gagnants, participants et rôle requis", () => {
  const embed = embedConcours(concoursFactice({ participants: ["1", "2"], roleRequisId: ID_ROLE, nombreGagnants: 3 })).toJSON();
  assert.ok(embed.title.includes("oncours"));
  assert.ok(embed.title.includes("Skin rare"));
  const champs = Object.fromEntries(embed.fields.map((champ) => [champ.name, champ.value]));
  assert.match(champs["Fin"], /<t:\d+:f> \(<t:\d+:R>\)/);
  assert.strictEqual(champs["Gagnants"], "3");
  assert.strictEqual(champs["Participants"], "2");
  assert.strictEqual(champs["Rôle requis"], `<@&${ID_ROLE}>`);
});

test("embed terminé : gagnants nommés", () => {
  const embed = embedConcours(concoursFactice({ termine: true, gagnants: ["1"], participants: ["1", "2"] })).toJSON();
  assert.ok(embed.title.includes("terminé"));
  const champs = Object.fromEntries(embed.fields.map((champ) => [champ.name, champ.value]));
  assert.strictEqual(champs["Gagnant(s)"], "<@1>");
});

test("boutons : « Participer » seul tant que le concours est actif", () => {
  const rangees = composantsConcours(concoursFactice()).map((rangee) => rangee.toJSON());
  assert.strictEqual(rangees.length, 1);
  assert.strictEqual(rangees[0].components.length, 1);
  assert.strictEqual(rangees[0].components[0].custom_id, "CONCOURS_PARTICIPER");
  assert.ok(!rangees[0].components[0].disabled);
});

test("boutons : après la fin, « Participer » est désactivé et « Relancer le tirage » apparaît", () => {
  const rangees = composantsConcours(concoursFactice({ termine: true })).map((rangee) => rangee.toJSON());
  assert.strictEqual(rangees[0].components.length, 2);
  assert.strictEqual(rangees[0].components[0].disabled, true);
  assert.strictEqual(rangees[0].components[1].custom_id, "CONCOURS_RELANCER");
});

test("/concours : la modale propose titre, lot, durée, gagnants et un rôle facultatif", async () => {
  const interaction = interactionFactice({ droits: DROIT_GERER });
  await commandeConcours.execute(interaction);
  const fenetre = derniereReponse(interaction);
  assert.strictEqual(fenetre.genre, "showModal");
  const json = fenetre.contenu.toJSON();
  assert.strictEqual(json.custom_id, "CONCOURS_CREER_MODAL");
  assert.deepStrictEqual(json.components.map((libelle) => libelle.label), ["Titre", "Lot", "Durée", "Nombre de gagnants", "Rôle requis (facultatif)"]);
  assert.strictEqual(json.components[4].component.type, 6);
  assert.strictEqual(json.components[4].component.required, false);
});

test("/concours sans droit de gérer les messages : refus, aucune fenêtre", async () => {
  const interaction = interactionFactice({ droits: [] });
  await commandeConcours.execute(interaction);
  assert.strictEqual(interaction.reponses.some((reponse) => reponse.genre === "showModal"), false);
  assert.ok(contenusDe(interaction).some((texte) => /pas le droit/.test(texte)));
});

test("formulaire : une durée invalide ou des gagnants hors bornes ne créent rien", async () => {
  const cas = [
    { ...CHAMPS_VALIDES, duree: "abc" },
    { ...CHAMPS_VALIDES, gagnants: "12" },
  ];
  for (const champs of cas) {
    const interaction = interactionFactice({ droits: DROIT_GERER, champs });
    let creations = 0;
    await avecFaux([[Concours, "create", async () => { creations += 1; }]], () => interactionsConcours.creerConcours(interaction));
    assert.strictEqual(creations, 0);
    assert.strictEqual(interaction.channel.envois.length, 0);
    assert.ok(contenusDe(interaction).some((texte) => /Durée invalide|entre 1 et 10/.test(texte)));
  }
});

test("formulaire valide : concours publié, enregistré avec son rôle requis, puis confirmé", async () => {
  const interaction = interactionFactice({
    droits: DROIT_GERER,
    champs: { ...CHAMPS_VALIDES, titre: " Skin rare " },
    roles: new Map([[ID_ROLE, { id: ID_ROLE }]]),
  });
  const crees = [];
  await avecFaux([[Concours, "create", async (document) => { crees.push(document); return document; }]], () => interactionsConcours.creerConcours(interaction));
  assert.strictEqual(interaction.channel.envois.length, 1);
  assert.strictEqual(crees.length, 1);
  assert.strictEqual(crees[0].messageId, ID_MESSAGE);
  assert.strictEqual(crees[0].titre, "Skin rare");
  assert.strictEqual(crees[0].nombreGagnants, 2);
  assert.strictEqual(crees[0].roleRequisId, ID_ROLE);
  assert.ok(crees[0].finAt.getTime() > Date.now());
  assert.ok(contenusDe(interaction).some((texte) => /Concours lancé/.test(texte)));
});

test("formulaire sans rôle requis : aucun rôle enregistré", async () => {
  const interaction = interactionFactice({ droits: DROIT_GERER, champs: CHAMPS_VALIDES, roles: null });
  const crees = [];
  await avecFaux([[Concours, "create", async (document) => { crees.push(document); return document; }]], () => interactionsConcours.creerConcours(interaction));
  assert.strictEqual(crees[0].roleRequisId, null);
});

test("formulaire : si l'enregistrement échoue, le message publié est retiré et l'erreur signalée", async () => {
  const message = messageFactice();
  const interaction = interactionFactice({ droits: DROIT_GERER, champs: CHAMPS_VALIDES, message });
  await avecFaux([[Concours, "create", async () => { throw new Error("base indisponible"); }]], () => interactionsConcours.creerConcours(interaction));
  assert.strictEqual(message.supprime, true);
  assert.ok(contenusDe(interaction).some((texte) => /erreur/i.test(texte)));
});

test("participation : concours introuvable ou terminé : refus, aucune écriture", async () => {
  const interaction = interactionFactice();
  let ecritures = 0;
  await avecFaux([
    [Concours, "findOne", async () => null],
    [Concours, "findOneAndUpdate", async () => { ecritures += 1; }],
  ], () => interactionsConcours.participerConcours(interaction));
  assert.strictEqual(ecritures, 0);
  assert.ok(contenusDe(interaction).some((texte) => /terminé/.test(texte)));
});

test("participation : rôle requis absent : refus, aucune écriture", async () => {
  const interaction = interactionFactice({ membreRoles: [] });
  let ecritures = 0;
  await avecFaux([
    [Concours, "findOne", async () => concoursFactice({ roleRequisId: ID_ROLE })],
    [Concours, "findOneAndUpdate", async () => { ecritures += 1; }],
  ], () => interactionsConcours.participerConcours(interaction));
  assert.strictEqual(ecritures, 0);
  assert.ok(contenusDe(interaction).some((texte) => texte.includes(`<@&${ID_ROLE}>`)));
});

test("participation : rôle requis présent, première inscription ($addToSet) et confirmation", async () => {
  const interaction = interactionFactice({ membreRoles: [ID_ROLE] });
  const mises = [];
  const filtres = [];
  await avecFaux([
    [Concours, "findOne", async () => concoursFactice({ roleRequisId: ID_ROLE })],
    [Concours, "findOneAndUpdate", async (filtre, modification) => {
      filtres.push(filtre);
      mises.push(modification);
      return concoursFactice({ roleRequisId: ID_ROLE, participants: [ID_MEMBRE] });
    }],
  ], () => interactionsConcours.participerConcours(interaction));
  assert.deepStrictEqual(mises[0], { $addToSet: { participants: ID_MEMBRE } });
  // La mise à jour ne compte que si le concours est encore actif : un clic après la fin est refusé par la base.
  assert.strictEqual(filtres[0].termine, false);
  assert.ok(filtres[0].finAt.$gt instanceof Date);
  assert.ok(interaction.reponses.some((reponse) => reponse.genre === "update"));
  assert.ok(contenusDe(interaction).some((texte) => /participes au concours/.test(texte)));
});

test("participation : second clic retire la personne ($pull)", async () => {
  const interaction = interactionFactice();
  const mises = [];
  await avecFaux([
    [Concours, "findOne", async () => concoursFactice({ participants: [ID_MEMBRE] })],
    [Concours, "findOneAndUpdate", async (filtre, modification) => {
      mises.push(modification);
      return concoursFactice({ participants: [] });
    }],
  ], () => interactionsConcours.participerConcours(interaction));
  assert.deepStrictEqual(mises[0], { $pull: { participants: ID_MEMBRE } });
  assert.ok(contenusDe(interaction).some((texte) => /ne participes plus/.test(texte)));
});

test("participation : clic arrivé après la fin : refus, message non modifié", async () => {
  const interaction = interactionFactice();
  await avecFaux([
    [Concours, "findOne", async () => concoursFactice({ finAt: DANS_UNE_HEURE })],
    [Concours, "findOneAndUpdate", async () => null],
  ], () => interactionsConcours.participerConcours(interaction));
  assert.strictEqual(interaction.reponses.some((reponse) => reponse.genre === "update"), false);
  assert.ok(contenusDe(interaction).some((texte) => /terminé/.test(texte)));
});

test("relance : réservée aux modérateurs", async () => {
  const interaction = interactionFactice({ droits: [] });
  let recherches = 0;
  await avecFaux([[Concours, "findOne", async () => { recherches += 1; return null; }]], () => interactionsConcours.relancerTirage(interaction));
  assert.strictEqual(recherches, 0);
  assert.ok(contenusDe(interaction).some((texte) => /Seul un modérateur/.test(texte)));
});

test("relance : tirage parmi les participants, gagnant précédent écarté, message mis à jour", async () => {
  const message = messageFactice();
  const interaction = interactionFactice({ droits: DROIT_GERER, message });
  const mises = [];
  await avecFaux([
    [Concours, "findOne", async () => concoursFactice({ termine: true, participants: ["a", "b", "c"], gagnants: ["a"] })],
    [Concours, "findOneAndUpdate", async (filtre, modification) => {
      mises.push(modification);
      return concoursFactice({ termine: true, participants: ["a", "b", "c"], gagnants: modification.$set.gagnants });
    }],
  ], () => interactionsConcours.relancerTirage(interaction));
  const nouveaux = mises[0].$set.gagnants;
  assert.strictEqual(nouveaux.length, 1);
  assert.notStrictEqual(nouveaux[0], "a");
  const reponsePublique = interaction.reponses.find((reponse) => reponse.genre === "reply");
  assert.strictEqual(reponsePublique.contenu.flags, undefined);
  assert.deepStrictEqual(reponsePublique.contenu.allowedMentions, { users: nouveaux });
  assert.strictEqual(message.editions.length, 1);
});

test("relance : concours pas encore terminé : refus", async () => {
  const interaction = interactionFactice({ droits: DROIT_GERER });
  await avecFaux([[Concours, "findOne", async () => null]], () => interactionsConcours.relancerTirage(interaction));
  assert.ok(contenusDe(interaction).some((texte) => /pas encore terminé/.test(texte)));
});

test("fin : concours échu, gagnant tiré, message mis à jour et annonce avec mention", async () => {
  const message = messageFactice();
  const salon = salonFactice(message);
  const echus = [concoursFactice({ finAt: IL_Y_A_UNE_HEURE, participants: [ID_AUTRE] })];
  const reclamations = [];
  await avecFaux([
    [Concours, "find", () => ({ limit: async () => echus })],
    [Concours, "findOneAndUpdate", async (filtre, modification) => {
      reclamations.push(filtre);
      return { ...echus[0], termine: true, gagnants: modification.$set.gagnants };
    }],
  ], () => terminerConcoursEchus(botFactice(salon), Date.now()));
  assert.strictEqual(reclamations.length, 1);
  // La réclamation ne vise que les concours encore ouverts : c'est ce qui empêche une double annonce.
  assert.strictEqual(reclamations[0].termine, false);
  assert.strictEqual(salon.envois.length, 1);
  assert.ok(salon.envois[0].content.includes(`<@${ID_AUTRE}>`));
  assert.deepStrictEqual(salon.envois[0].allowedMentions, { users: [ID_AUTRE] });
  assert.strictEqual(message.editions.length, 1);
});

test("fin : concours déjà réclamé par un autre passage : aucune annonce", async () => {
  const salon = salonFactice();
  await avecFaux([
    [Concours, "find", () => ({ limit: async () => [concoursFactice({ finAt: IL_Y_A_UNE_HEURE, participants: [ID_AUTRE] })] })],
    [Concours, "findOneAndUpdate", async () => null],
  ], () => terminerConcoursEchus(botFactice(salon), Date.now()));
  assert.strictEqual(salon.envois.length, 0);
});

test("fin : personne n'a participé : annonce sans gagnant", async () => {
  const salon = salonFactice();
  await avecFaux([
    [Concours, "find", () => ({ limit: async () => [concoursFactice({ finAt: IL_Y_A_UNE_HEURE, participants: [] })] })],
    [Concours, "findOneAndUpdate", async (filtre, modification) => ({ ...concoursFactice({ termine: true }), gagnants: modification.$set.gagnants })],
  ], () => terminerConcoursEchus(botFactice(salon), Date.now()));
  assert.strictEqual(salon.envois.length, 1);
  assert.ok(salon.envois[0].content.includes("participé au concours"));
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
