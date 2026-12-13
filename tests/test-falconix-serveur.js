"use strict";
// Tests des Falconix du serveur (/setconfig, section Falconix) : interrupteur, ajout et retrait pour un membre,
// journal des ajustements, et effets sur /rank, la boutique, le menu /setconfig, le bingo et le prestige.
// Lancement : node tests/test-falconix-serveur.js (depuis la racine du dépôt).
// Même principe que les autres tests : config.json et la base sont remplacés, aucun réseau.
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

const canvas = require("@napi-rs/canvas");
canvas.loadImage = async () => canvas.createCanvas(2, 2);

// /rank rafraîchit sa carte après 2 minutes : ce minuteur ne doit ni être attendu ni retenir le processus.
const vraiSetTimeout = global.setTimeout;
global.setTimeout = (fonction, delai, ...reste) => (delai === 120000 ? { unref() {} } : vraiSetTimeout(fonction, delai, ...reste));

const { ButtonStyle, MessageFlags } = require("discord.js");
const User = require(path.join(RACINE, "models", "experience.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
const falconixServeur = require(path.join(RACINE, "utils", "falconixServeur.js"));
const falconix = require(path.join(RACINE, "interactions", "falconix.js"));
const messagesRandom = require(path.join(RACINE, "models", "messageRandom.js"));
const boutique = require(path.join(RACINE, "utils", "boutique.js"));
const boutiqueAdmin = require(path.join(RACINE, "utils", "boutiqueAdmin.js"));
const imagesDistantes = require(path.join(RACINE, "utils", "imagesDistantes.js"));

// Remplacements posés avant de charger /setconfig et /rank, qui lisent ces fonctions au chargement.
boutique.chargerBoutique = async () => ({ articles: [] });
let optionsPanneau = null;
boutiqueAdmin.vuePanneauBoutique = (_boutique, options) => {
  optionsPanneau = options;
  return { embeds: [], components: [] };
};
imagesDistantes.chargerImageDistante = async () => canvas.createCanvas(4, 4);

const setconfig = require(path.join(RACINE, "Events", "interactionsetconfig.js"));
const rank = require(path.join(RACINE, "commands", "levels", "rank.js"));

const SERVEUR = "100000000000000001";
const ADMIN = "100000000000000003";
const MEMBRE = "100000000000000002";
const SALON_LOGS = "100000000000000010";

// Base factice : la configuration du serveur, les profils des membres et les écritures reçues.
let configuration = null;
let profils = new Map();
let ecritures = { serveur: [], profils: [] };
let panneBase = false; // lecture de la configuration en échec
let echecEnvoiLogs = false;
const salonLogs = {
  id: SALON_LOGS,
  envois: [],
  async send(options) {
    if (echecEnvoiLogs) throw new Error("envoi refusé");
    this.envois.push(options);
    return {};
  },
};

const copie = (objet) => (objet ? { ...objet } : objet);

// Lecture awaitable, avec .lean() comme Mongoose (configServeur l'utilise).
function lecture(valeur) {
  const promesse = Promise.resolve(copie(valeur));
  promesse.lean = () => Promise.resolve(copie(valeur));
  return promesse;
}

ServerConfig.findOne = (filtre) => {
  if (panneBase) throw new Error("base indisponible");
  return lecture(configuration && configuration.serverID === filtre.serverID ? configuration : null);
};
ServerConfig.findOneAndUpdate = async (filtre, maj) => {
  ecritures.serveur.push({ filtre, maj });
  configuration = { ...(configuration ?? { serverID: filtre.serverID }), ...(maj.$set ?? {}) };
  return copie(configuration);
};

function profilMembre(surcharges = {}) {
  return {
    userID: MEMBRE, serverID: SERVEUR, username: "membre", level: 5, xp: 1000, careerXP: 1000, prestige: 0,
    voiceTime: 3600, messageCount: 42, bumps: 2, maxDaily: 3, consecutiveDaily: 0, falconix: 10, jetonsRattrapage: 0,
    ...surcharges,
  };
}
function trouverProfil(filtre) {
  const profil = profils.get(filtre.userID);
  return profil && profil.serverID === filtre.serverID ? profil : undefined;
}
User.findOne = async (filtre) => copie(trouverProfil(filtre));
User.countDocuments = async () => 0;
User.findOneAndUpdate = async (filtre, maj) => {
  ecritures.profils.push({ filtre, maj });
  const profil = trouverProfil(filtre);
  if (!profil) return null;
  // Écriture conditionnelle : le filtre peut exiger un solde minimal, comme la base.
  if (filtre.falconix?.$gte !== undefined && (Number(profil.falconix) || 0) < filtre.falconix.$gte) return null;
  for (const [cle, valeur] of Object.entries(maj.$inc ?? {})) profil[cle] = (Number(profil[cle]) || 0) + valeur;
  return copie(profil);
};

// Interaction minimale : chaque réponse est notée dans reponses. admin donne ou retire la permission d'administrateur.
function fauxInteraction({ admin = true, customId = "FALCONIX_TOGGLE", valeurs = [], champs = null } = {}) {
  const reponses = [];
  const noter = (type) => async (options) => {
    reponses.push({ type, ...options });
    return {};
  };
  return {
    customId,
    values: valeurs,
    guild: { id: SERVEUR, channels: { cache: new Map([[SALON_LOGS, salonLogs]]) } },
    user: { id: ADMIN, username: "admin", displayAvatarURL: () => "https://cdn.example.test/admin.png" },
    memberPermissions: { has: () => admin },
    fields: champs,
    reponses,
    reply: noter("reply"),
    update: noter("update"),
    showModal: async (fenetre) => {
      reponses.push({ type: "showModal", fenetre });
      return {};
    },
  };
}

// Interaction de /rank : le membre a un profil, et la carte envoyée est notée dans reponses.
function fauxRang() {
  const reponses = [];
  return {
    reponses,
    guild: { id: SERVEUR, members: { fetch: async () => null } },
    user: { id: MEMBRE, tag: "membre#0001", username: "membre", displayAvatarURL: () => "https://cdn.example.test/membre.png" },
    member: null,
    deferReply: async () => {
      reponses.push({ type: "defer" });
      return {};
    },
    editReply: async (options) => {
      reponses.push({ type: "editReply", ...options });
      return { delete: async () => {} };
    },
  };
}

// Remet à zéro la base factice, les écritures et le cache de la configuration.
function reinitialiser({ config = { serverID: SERVEUR, serverName: "Serveur de test", logChannelID: SALON_LOGS } } = {}) {
  configuration = config ? { ...config } : null;
  profils = new Map();
  ecritures = { serveur: [], profils: [] };
  panneBase = false;
  echecEnvoiLogs = false;
  salonLogs.envois.length = 0;
  optionsPanneau = null;
  configServeur.invaliderConfigServeur(SERVEUR);
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("sans réglage, les Falconix sont actifs ; seul un réglage à false les coupe", () => {
  assert.strictEqual(falconixServeur.falconixActifPour(null), true);
  assert.strictEqual(falconixServeur.falconixActifPour({}), true);
  assert.strictEqual(falconixServeur.falconixActifPour({ falconixActif: true }), true);
  assert.strictEqual(falconixServeur.falconixActifPour({ falconixActif: false }), false);
});

test("le réglage du serveur est lu depuis la configuration, avec le cache de 60 secondes", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: false } });
  assert.strictEqual(await falconixServeur.falconixActifServeur(SERVEUR), false);
  configuration.falconixActif = true; // changement fait hors de /setconfig : le cache répond encore l'ancienne valeur
  assert.strictEqual(await falconixServeur.falconixActifServeur(SERVEUR), false);
});

test("une lecture de configuration en échec laisse les Falconix actifs, sans lever d'erreur", async () => {
  reinitialiser({ config: null });
  panneBase = true;
  const erreurAffichee = console.error;
  console.error = () => {};
  try {
    assert.strictEqual(await falconixServeur.falconixActifServeur(SERVEUR), true);
  } finally {
    console.error = erreurAffichee;
  }
});

test("un administrateur coupe les Falconix : le réglage est écrit, et la boutique le voit tout de suite", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: true } });
  assert.strictEqual(await falconixServeur.falconixActifServeur(SERVEUR), true); // valeur mise en cache
  const interaction = fauxInteraction();
  await falconix.basculerFalconixServeur(interaction);
  assert.strictEqual(configuration.falconixActif, false);
  assert.strictEqual(await falconixServeur.falconixActifServeur(SERVEUR), false, "le cache ne doit pas garder l'ancienne valeur");
  const [vue] = interaction.reponses;
  assert.strictEqual(vue.type, "update");
  assert.ok(vue.embeds[0].data.description.includes("ésactivés sur ce serveur"), vue.embeds[0].data.description);
});

test("une coupure puis une réactivation des Falconix sont chacune écrites", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: true } });
  await falconix.basculerFalconixServeur(fauxInteraction());
  await falconix.basculerFalconixServeur(fauxInteraction());
  assert.strictEqual(configuration.falconixActif, true);
  assert.strictEqual(ecritures.serveur.length, 2);
});

test("un membre sans droit d'administrateur ne peut ni couper les Falconix ni les modifier", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: true } });
  const interaction = fauxInteraction({ admin: false });
  await falconix.basculerFalconixServeur(interaction);
  assert.strictEqual(configuration.falconixActif, true);
  assert.strictEqual(ecritures.serveur.length, 0);
  assert.strictEqual(interaction.reponses[0].flags, MessageFlags.Ephemeral);
  assert.ok(interaction.reponses[0].content.includes("administrateurs"));
});

test("l'écran Falconix : bouton rouge pour couper quand ils sont actifs, vert pour les réactiver", () => {
  const actifs = falconix.construireVueFalconix({ falconixActif: true });
  const coupure = actifs.components[0].toJSON().components[0];
  assert.strictEqual(coupure.custom_id, "FALCONIX_TOGGLE");
  assert.strictEqual(coupure.style, ButtonStyle.Danger);
  assert.deepStrictEqual(
    actifs.components[1].toJSON().components.map((bouton) => bouton.custom_id),
    ["FALCONIX_AJOUTER", "FALCONIX_RETIRER"]
  );
  assert.strictEqual(actifs.components[2].toJSON().components[0].custom_id, "setConfigCustomID");

  const coupes = falconix.construireVueFalconix({ falconixActif: false });
  assert.strictEqual(coupes.components[0].toJSON().components[0].style, ButtonStyle.Success);
  assert.ok(coupes.embeds[0].toJSON().description.includes("ésactivés sur ce serveur"));
});

test("ajout ou retrait : un menu de sélection de membre s'ouvre en privé", async () => {
  reinitialiser();
  const interaction = fauxInteraction({ customId: "FALCONIX_AJOUTER" });
  await falconix.demanderMembreFalconix(interaction, "ajouter");
  const [reponse] = interaction.reponses;
  assert.strictEqual(reponse.flags, MessageFlags.Ephemeral);
  assert.strictEqual(reponse.components[0].toJSON().components[0].custom_id, "FALCONIX_MEMBRE|ajouter");
});

test("le membre choisi ouvre la fenêtre du montant ; un identifiant invalide est refusé", async () => {
  reinitialiser();
  const choix = fauxInteraction({ customId: "FALCONIX_MEMBRE|retirer", valeurs: [MEMBRE] });
  await falconix.choisirMembreFalconix(choix);
  const [fenetre] = choix.reponses;
  assert.strictEqual(fenetre.type, "showModal");
  assert.strictEqual(fenetre.fenetre.toJSON().custom_id, `FALCONIX_MONTANT|retirer|${MEMBRE}`);

  const invalide = fauxInteraction({ customId: "FALCONIX_MEMBRE|retirer", valeurs: ["abc"] });
  await falconix.choisirMembreFalconix(invalide);
  assert.ok(invalide.reponses[0].content.includes("Demande invalide"));
});

test("ajout : le solde augmente, la confirmation s'affiche et le journal signale les deux soldes", async () => {
  reinitialiser();
  profils.set(MEMBRE, profilMembre({ falconix: 10 }));
  const interaction = fauxInteraction({ customId: `FALCONIX_MONTANT|ajouter|${MEMBRE}`, champs: { getTextInputValue: () => "2,5" } });
  await falconix.enregistrerMontantFalconix(interaction);
  assert.strictEqual(profils.get(MEMBRE).falconix, 12.5);
  const [reponse] = interaction.reponses;
  assert.strictEqual(reponse.flags, MessageFlags.Ephemeral);
  assert.ok(reponse.content.includes("Nouveau solde : `12,5 Falconix`"), reponse.content);
  assert.strictEqual(salonLogs.envois.length, 1);
  assert.ok(salonLogs.envois[0].embeds[0].data.description.includes("10 → 12,5 Falconix"), salonLogs.envois[0].embeds[0].data.description);
});

test("retrait : le solde diminue ; un retrait au-delà du solde est refusé sans rien modifier", async () => {
  reinitialiser();
  profils.set(MEMBRE, profilMembre({ falconix: 3 }));
  const trop = fauxInteraction({ customId: `FALCONIX_MONTANT|retirer|${MEMBRE}`, champs: { getTextInputValue: () => "5" } });
  await falconix.enregistrerMontantFalconix(trop);
  assert.strictEqual(profils.get(MEMBRE).falconix, 3, "le solde ne doit pas être touché");
  assert.ok(trop.reponses[0].content.includes("Retrait impossible"), trop.reponses[0].content);
  assert.strictEqual(salonLogs.envois.length, 0, "rien à journaliser");

  const retrait = fauxInteraction({ customId: `FALCONIX_MONTANT|retirer|${MEMBRE}`, champs: { getTextInputValue: () => "1" } });
  await falconix.enregistrerMontantFalconix(retrait);
  assert.strictEqual(profils.get(MEMBRE).falconix, 2);
  assert.strictEqual(salonLogs.envois.length, 1);
});

test("un membre sans profil, un montant invalide ou un identifiant faux sont refusés avant toute écriture", async () => {
  reinitialiser();
  const sansProfil = fauxInteraction({ customId: `FALCONIX_MONTANT|ajouter|${MEMBRE}`, champs: { getTextInputValue: () => "5" } });
  await falconix.enregistrerMontantFalconix(sansProfil);
  assert.ok(sansProfil.reponses[0].content.includes("pas encore de profil"), sansProfil.reponses[0].content);

  profils.set(MEMBRE, profilMembre());
  const nul = fauxInteraction({ customId: `FALCONIX_MONTANT|ajouter|${MEMBRE}`, champs: { getTextInputValue: () => "0" } });
  await falconix.enregistrerMontantFalconix(nul);
  assert.ok(nul.reponses[0].content.includes("Montant invalide"), nul.reponses[0].content);

  const faux = fauxInteraction({ customId: "FALCONIX_MONTANT|ajouter|pas-un-identifiant", champs: { getTextInputValue: () => "5" } });
  await falconix.enregistrerMontantFalconix(faux);
  assert.ok(faux.reponses[0].content.includes("Demande invalide"), faux.reponses[0].content);
  assert.strictEqual(ecritures.profils.length, 0, "aucune écriture sur les profils");
});

test("un journal coupé ne signale rien ; un échec du journal n'annule pas l'ajustement", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", logChannelID: SALON_LOGS, journauxDesactives: ["falconixAdmin"] } });
  profils.set(MEMBRE, profilMembre({ falconix: 1 }));
  const coupe = fauxInteraction({ customId: `FALCONIX_MONTANT|ajouter|${MEMBRE}`, champs: { getTextInputValue: () => "1" } });
  await falconix.enregistrerMontantFalconix(coupe);
  assert.strictEqual(salonLogs.envois.length, 0);
  assert.strictEqual(profils.get(MEMBRE).falconix, 2);

  reinitialiser();
  profils.set(MEMBRE, profilMembre({ falconix: 1 }));
  echecEnvoiLogs = true;
  const erreurAffichee = console.error;
  console.error = () => {};
  try {
    const echec = fauxInteraction({ customId: `FALCONIX_MONTANT|ajouter|${MEMBRE}`, champs: { getTextInputValue: () => "1" } });
    await falconix.enregistrerMontantFalconix(echec);
    assert.strictEqual(profils.get(MEMBRE).falconix, 2, "l'ajustement reste appliqué");
    assert.ok(echec.reponses[0].content.includes("Nouveau solde"), echec.reponses[0].content);
  } finally {
    console.error = erreurAffichee;
  }
});

test("Falconix coupés : le bouton Boutique d'une carte /rank déjà affichée répond que la boutique est fermée", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: false } });
  const interaction = { ...fauxInteraction({ customId: "BOUTIQUE_OUVRIR" }), isButton: () => true, isStringSelectMenu: () => false };
  await boutique.gererBoutique(interaction, {});
  assert.strictEqual(interaction.reponses.length, 1, "la boutique ne s'ouvre pas");
  assert.strictEqual(interaction.reponses[0].type, "reply");
  assert.strictEqual(interaction.reponses[0].flags, MessageFlags.Ephemeral);
  assert.ok(interaction.reponses[0].content.includes("fermée"), interaction.reponses[0].content);
});

test("/rank : Falconix actifs, la carte garde son bouton Boutique", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: true } });
  profils.set(MEMBRE, profilMembre());
  const interaction = fauxRang();
  await rank.execute(interaction);
  const carte = interaction.reponses.find((reponse) => reponse.type === "editReply");
  assert.strictEqual(carte.components.length, 1);
  assert.strictEqual(carte.components[0].toJSON().components[0].custom_id, "BOUTIQUE_OUVRIR");
  assert.strictEqual(carte.files.length, 1);
});

test("/rank : Falconix coupés, la carte reste affichée sans bouton Boutique", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: false } });
  profils.set(MEMBRE, profilMembre());
  const interaction = fauxRang();
  await rank.execute(interaction);
  const carte = interaction.reponses.find((reponse) => reponse.type === "editReply");
  assert.deepStrictEqual(carte.components, []);
  assert.strictEqual(carte.files.length, 1);
});

test("/setconfig : l'option Falconix ouvre l'écran Falconix", async () => {
  reinitialiser();
  const interaction = { ...fauxInteraction({ customId: "setConfigCustomID", valeurs: ["FALCONIX"] }), isStringSelectMenu: () => true };
  await setconfig.execute(interaction);
  const [vue] = interaction.reponses;
  assert.strictEqual(vue.type, "update");
  // Le titre utilise la graphie en gras de « 𝐅alconix » : seul « alconix » est en ASCII.
  assert.ok(vue.embeds[0].data.title.includes("alconix"), vue.embeds[0].data.title);
});

test("/setconfig : la boutique signale sa fermeture quand les Falconix sont coupés", async () => {
  reinitialiser({ config: { serverID: SERVEUR, serverName: "Serveur de test", falconixActif: false } });
  const coupee = { ...fauxInteraction({ customId: "setConfigCustomID", valeurs: ["BOUTIQUE"] }), isStringSelectMenu: () => true };
  await setconfig.execute(coupee);
  assert.ok(optionsPanneau.note.includes("sont désactivés"), optionsPanneau.note);

  reinitialiser();
  const active = { ...fauxInteraction({ customId: "setConfigCustomID", valeurs: ["BOUTIQUE"] }), isStringSelectMenu: () => true };
  await setconfig.execute(active);
  assert.strictEqual(optionsPanneau.note, null);
});

test("bingo : chaque phrase de gain contient « X Falconix » une seule fois, pour que le montant remplace ce passage", () => {
  // Le passage réel (remplacement dans bingoFunctions.js) est vérifié dans tests/test-bingo-fin.js.
  for (const phrase of messagesRandom.bingoGagnant) {
    assert.strictEqual(phrase.split("X Falconix").length, 2, `passage à remplacer une seule fois : ${phrase}`);
  }
});

test("bingo : les phrases sans récompense ne citent pas les Falconix et gardent le numéro", () => {
  assert.ok(messagesRandom.bingoGagnantSansFalconix.length > 0);
  for (const phrase of messagesRandom.bingoGagnantSansFalconix) {
    assert.ok(!phrase.includes("Falconix"), phrase);
    assert.ok(phrase.includes("<NUMERO>"), phrase);
  }
});

test("prestige : un Falconix offert seulement quand les Falconix sont actifs", () => {
  assert.deepStrictEqual(falconixServeur.incrementationPrestige(true), { prestige: 1, falconix: 1 });
  assert.deepStrictEqual(falconixServeur.incrementationPrestige(false), { prestige: 1 });
});

test("montant saisi : positif, jusqu'à 1000, virgule ou point, 3 décimales au plus", () => {
  const valides = { "5": 5, "2,5": 2.5, "0.001": 0.001, " 12,5 ": 12.5, "1000": 1000, "0,125": 0.125 };
  for (const [saisie, attendu] of Object.entries(valides)) {
    assert.strictEqual(falconixServeur.lireMontantFalconix(saisie), attendu, `saisie « ${saisie} »`);
  }
  for (const saisie of ["0", "-3", "0,0001", "1000,5", "1001", "abc", "", "1e3", null]) {
    assert.strictEqual(falconixServeur.lireMontantFalconix(saisie), null, `saisie « ${saisie} » refusée`);
  }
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
