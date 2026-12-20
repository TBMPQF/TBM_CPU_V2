"use strict";
// Tests du bonus Falconix du Daily : activation et taux de drop réglés dans /setconfig.
// Lancement : node tests/test-daily-falconix.js (depuis la racine du dépôt).
// Même principe que test-daily-atomique.js : config.json et la base sont remplacés, aucun réseau.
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
const configServeur = require(path.join(RACINE, "utils", "configServeur.js"));
configServeur.configServeur = async () => null;

const { ButtonStyle, MessageFlags } = require("discord.js");
const User = require(path.join(RACINE, "models", "experience.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const daily = require(path.join(RACINE, "interactions", "daily.js"));
const { lireReglagesDailyFalconix, tirerBonusFalconix, lireTauxDaily, ecrireTaux, formaterTaux } = require(path.join(RACINE, "utils", "dailyFalconix.js"));

const ID_SERVEUR = "100000000000000001";
const ID_MEMBRE = "100000000000000002";
const HEURE = 60 * 60 * 1000;

// Faux état : la fiche du membre (User), la configuration du serveur (ServerConfig) et les écritures reçues.
let fiche = null;
let configuration = null;
let ecritures = [];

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

User.findOne = async (filtre) => (fiche && correspond(fiche, filtre) ? copie(fiche) : null);
User.findOneAndUpdate = async (filtre, maj, options = {}) => {
  if (!fiche || !correspond(fiche, filtre)) return null;
  const avant = copie(fiche);
  appliquer(fiche, maj);
  return options.returnDocument === 'after' ? copie(fiche) : avant;
};
ServerConfig.findOne = async () => (configuration ? { ...configuration } : null);
ServerConfig.findOneAndUpdate = async (filtre, maj, options = {}) => {
  ecritures.push({ filtre, maj, options });
  configuration = { ...(configuration ?? {}), ...(maj.$set ?? {}) };
  return { ...configuration };
};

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

// Interaction minimale : chaque réponse est notée. `admin` donne ou retire la permission, `message` dit si l'action vient d'un message.
function fauxInteraction(reponses, { admin = true, message = true, champs = null } = {}) {
  const noter = (type) => async (options) => { reponses.push({ type, ...options }); return {}; };
  return {
    guild: { id: ID_SERVEUR, channels: { cache: new Map() }, roles: { cache: new Map() } },
    user: {
      id: ID_MEMBRE, username: "tester", tag: "tester#0001",
      displayAvatarURL: () => "https://cdn.example.test/a.png",
    },
    member: null,
    memberPermissions: { has: () => admin },
    message: message ? { id: "1" } : null,
    isFromMessage: () => message,
    fields: champs,
    reply: noter("reply"),
    update: noter("update"),
    deferReply: noter("defer"),
    editReply: noter("editReply"),
    showModal: async (fenetre) => { reponses.push({ type: "showModal", fenetre }); return {}; },
  };
}

// Suite de tirages donnée à tirerBonusFalconix : un appel de plus que prévu fait échouer le test.
function suite(valeurs) {
  let i = 0;
  return () => {
    assert.ok(i < valeurs.length, "le hasard est appelé plus souvent que prévu");
    i += 1;
    return valeurs[i - 1];
  };
}

// Remplace Math.random par une valeur fixe le temps d'un appel (le Daily tire aussi l'index de ses messages).
async function avecHasard(valeur, fonction) {
  const originale = Math.random;
  Math.random = () => valeur;
  try {
    return await fonction();
  } finally {
    Math.random = originale;
  }
}

const bot = { channels: { cache: new Map() } };
const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

test("sans réglage, le bonus reste actif à 8 %", () => {
  assert.deepStrictEqual(lireReglagesDailyFalconix(null), { actif: true, taux: 8 });
  assert.deepStrictEqual(lireReglagesDailyFalconix({ dailyFalconixTaux: null }), { actif: true, taux: 8 });
  assert.deepStrictEqual(lireReglagesDailyFalconix({}), { actif: true, taux: 8 });
});

test("les réglages enregistrés sont lus tels quels, y compris un taux de 0", () => {
  assert.deepStrictEqual(lireReglagesDailyFalconix({ dailyFalconixActif: false, dailyFalconixTaux: 0 }), { actif: false, taux: 0 });
  assert.deepStrictEqual(lireReglagesDailyFalconix({ dailyFalconixActif: true, dailyFalconixTaux: 12.5 }), { actif: true, taux: 12.5 });
});

test("un taux hors de 0 à 100 revient à la valeur par défaut", () => {
  assert.strictEqual(lireReglagesDailyFalconix({ dailyFalconixTaux: 150 }).taux, 8);
  assert.strictEqual(lireReglagesDailyFalconix({ dailyFalconixTaux: -1 }).taux, 8);
});

test("le bonus tombe quand le tirage est sous le taux, et son montant suit le second tirage", () => {
  assert.deepStrictEqual(tirerBonusFalconix({ actif: true, taux: 8 }, suite([0.07, 0.5])), { gagne: true, montant: 0.5 });
});

test("au taux exact le bonus ne tombe pas, et aucun second tirage n'est fait", () => {
  assert.deepStrictEqual(tirerBonusFalconix({ actif: true, taux: 8 }, suite([0.08])), { gagne: false, montant: 0 });
});

test("bonus désactivé : aucun tirage et aucun Falconix, même à 100 %", () => {
  let appels = 0;
  const resultat = tirerBonusFalconix({ actif: false, taux: 100 }, () => { appels += 1; return 0; });
  assert.deepStrictEqual(resultat, { gagne: false, montant: 0 });
  assert.strictEqual(appels, 0);
});

test("taux à 0 : jamais de bonus, et aucun tirage", () => {
  let appels = 0;
  assert.deepStrictEqual(tirerBonusFalconix({ actif: true, taux: 0 }, () => { appels += 1; return 0; }), { gagne: false, montant: 0 });
  assert.strictEqual(appels, 0);
});

test("taux à 100 : le bonus tombe à chaque Daily, de 0,3 à 0,7 Falconix", () => {
  assert.deepStrictEqual(tirerBonusFalconix({ actif: true, taux: 100 }, suite([0.9999, 0])), { gagne: true, montant: 0.3 });
  assert.deepStrictEqual(tirerBonusFalconix({ actif: true, taux: 100 }, suite([0.9999, 0.9999])), { gagne: true, montant: 0.7 });
});

test("le montant reste entre 0,3 et 0,7 avec au plus trois décimales", () => {
  for (let k = 0; k < 1000; k += 1) {
    const { gagne, montant } = tirerBonusFalconix({ actif: true, taux: 100 }, suite([0, k / 1000]));
    assert.ok(gagne);
    assert.ok(montant >= 0.3 && montant <= 0.7, `montant hors bornes : ${montant}`);
    assert.strictEqual(Number(montant.toFixed(3)), montant);
  }
});

test("la saisie du taux accepte la virgule et le point, et refuse le reste", () => {
  const valides = { "8": 8, "12,5": 12.5, " 7.25 ": 7.25, "0": 0, "100": 100, "100,00": 100 };
  for (const [saisie, attendu] of Object.entries(valides)) {
    assert.strictEqual(lireTauxDaily(saisie), attendu, `« ${saisie} » doit donner ${attendu}`);
  }
  for (const saisie of ["", "abc", "-1", "101", "100,01", "12,345", "8,", "1e3", "1000", null]) {
    assert.strictEqual(lireTauxDaily(saisie), null, `« ${saisie} » doit être refusée`);
  }
});

test("le taux s'affiche avec une virgule", () => {
  assert.strictEqual(ecrireTaux(8), "8");
  assert.strictEqual(ecrireTaux(12.5), "12,5");
  assert.strictEqual(formaterTaux(8), "8 %");
  assert.strictEqual(formaterTaux(12.5), "12,5 %");
});

test("bonus désactivé : un Daily ne verse aucun Falconix, l'XP est quand même versée", async () => {
  fiche = nouvelleFiche();
  configuration = { dailyFalconixActif: false, dailyFalconixTaux: 100 };
  const reponses = [];
  await avecHasard(0, () => daily.reclamerDailyXP(fauxInteraction(reponses), bot));
  assert.strictEqual(fiche.falconix, 0);
  assert.strictEqual(fiche.xp, 1000 + 200);
  const annonceBonus = reponses.some((reponse) => reponse.embeds?.[0]?.data?.fields?.some((champ) => champ.name === "🪙 Bonus surprise !"));
  assert.ok(!annonceBonus, "aucune annonce de bonus Falconix");
});

test("bonus actif à 100 % : un Daily verse le Falconix tiré", async () => {
  fiche = nouvelleFiche();
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 100 };
  const reponses = [];
  await avecHasard(0, () => daily.reclamerDailyXP(fauxInteraction(reponses), bot));
  assert.ok(Math.abs(fiche.falconix - 0.3) < 1e-9, `attendu 0,3 Falconix, obtenu ${fiche.falconix}`);
});

test("sans réglage, le Daily garde ses 8 % : un tirage à 50 % ne donne rien", async () => {
  fiche = nouvelleFiche();
  configuration = null;
  const reponses = [];
  await avecHasard(0.5, () => daily.reclamerDailyXP(fauxInteraction(reponses), bot));
  assert.strictEqual(fiche.falconix, 0);
});

test("le bouton d'activation désactive le bonus et redessine le panneau", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 8, dailyChannelName: "daily" };
  const reponses = [];
  await daily.basculerFalconixDaily(fauxInteraction(reponses));
  assert.strictEqual(ecritures.length, 1);
  assert.strictEqual(ecritures[0].maj.$set.dailyFalconixActif, false);
  const panneau = reponses.find((reponse) => reponse.type === "update");
  assert.ok(panneau, "le panneau doit être redessiné");
  const boutonBascule = panneau.components[1].components[0].data;
  assert.strictEqual(boutonBascule.custom_id, "DAILY_FALCONIX_TOGGLE");
  assert.strictEqual(boutonBascule.style, ButtonStyle.Success, "désactivé : le bouton propose d'activer");
  assert.ok(panneau.embeds[0].data.description.includes("n'en donne plus"));
});

test("le bouton d'activation réactive le bonus", async () => {
  configuration = { dailyFalconixActif: false, dailyFalconixTaux: 8, dailyChannelName: "daily" };
  const reponses = [];
  await daily.basculerFalconixDaily(fauxInteraction(reponses));
  assert.strictEqual(ecritures[0].maj.$set.dailyFalconixActif, true);
  const panneau = reponses.find((reponse) => reponse.type === "update");
  assert.strictEqual(panneau.components[1].components[0].data.style, ButtonStyle.Secondary, "actif : le bouton propose de désactiver");
  assert.ok(panneau.embeds[0].data.description.includes("8 %"));
});

test("sans droit d'administrateur, les boutons ne modifient rien", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 8 };
  const reponses = [];
  await daily.basculerFalconixDaily(fauxInteraction(reponses, { admin: false }));
  await daily.ouvrirTauxDaily(fauxInteraction(reponses, { admin: false }));
  assert.strictEqual(ecritures.length, 0);
  assert.ok(reponses.every((reponse) => reponse.type === "reply" && reponse.flags === MessageFlags.Ephemeral));
});

test("le bouton de taux ouvre une fenêtre pré-remplie avec le taux actuel", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 12.5 };
  const reponses = [];
  await daily.ouvrirTauxDaily(fauxInteraction(reponses));
  const ouverte = reponses.find((reponse) => reponse.type === "showModal");
  assert.ok(ouverte, "une fenêtre doit s'ouvrir");
  const json = ouverte.fenetre.toJSON();
  assert.strictEqual(json.custom_id, "DAILY_FALCONIX_TAUX_MODAL");
  assert.strictEqual(json.components[0].components[0].value, "12,5");
});

test("un taux valide est enregistré et le panneau affiche le nouveau taux", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 8 };
  const reponses = [];
  await daily.enregistrerTauxDaily(fauxInteraction(reponses, { champs: { getTextInputValue: () => "12,5" } }));
  assert.strictEqual(ecritures.at(-1).maj.$set.dailyFalconixTaux, 12.5);
  const panneau = reponses.find((reponse) => reponse.type === "update");
  assert.ok(panneau, "le panneau doit être redessiné");
  assert.ok(panneau.components[1].components[1].data.label.endsWith("12,5 %"));
});

test("une saisie invalide ne change pas le taux et explique l'erreur", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 8 };
  for (const saisie of ["150", "abc", ""]) {
    const reponses = [];
    await daily.enregistrerTauxDaily(fauxInteraction(reponses, { champs: { getTextInputValue: () => saisie } }));
    assert.strictEqual(reponses[0].type, "reply", `« ${saisie} » doit être refusée`);
    assert.strictEqual(reponses[0].flags, MessageFlags.Ephemeral);
    assert.ok(reponses[0].content.includes("Taux invalide"));
  }
  assert.strictEqual(ecritures.length, 0);
});

test("une fenêtre qui ne vient pas d'un message répond par un message éphémère", async () => {
  configuration = { dailyFalconixActif: true, dailyFalconixTaux: 8 };
  const reponses = [];
  await daily.enregistrerTauxDaily(fauxInteraction(reponses, { message: false, champs: { getTextInputValue: () => "5" } }));
  assert.strictEqual(reponses[0].type, "reply");
  assert.strictEqual(reponses[0].flags, MessageFlags.Ephemeral);
  assert.strictEqual(ecritures.at(-1).maj.$set.dailyFalconixTaux, 5);
});

test("Falconix coupés sur le serveur : un Daily ne verse aucun Falconix, mais l'XP est versée", async () => {
  fiche = nouvelleFiche();
  configuration = { falconixActif: false, dailyFalconixActif: true, dailyFalconixTaux: 100 };
  const reponses = [];
  await avecHasard(0, () => daily.reclamerDailyXP(fauxInteraction(reponses), bot));
  assert.strictEqual(fiche.falconix, 0);
  assert.strictEqual(fiche.xp, 1000 + 200);
  const annonceBonus = reponses.some((reponse) => reponse.embeds?.[0]?.data?.fields?.some((champ) => champ.name === "🪙 Bonus surprise !"));
  assert.ok(!annonceBonus, "aucune annonce de bonus Falconix");
});

test("Falconix coupés : la récupération ne se paie pas en Falconix, et sans jeton elle est refusée", async () => {
  const lectureServeur = configServeur.configServeur;
  configServeur.configServeur = async () => ({ falconixActif: false });
  try {
    fiche = nouvelleFiche({ lostConsecutiveDaily: 2, falconix: 5, jetonsRattrapage: 0 });
    configuration = { falconixActif: false };
    const reponses = [];
    await daily.payerRecuperationFalconix(fauxInteraction(reponses));
    assert.strictEqual(fiche.falconix, 5, "aucun Falconix n'est débité");
    assert.strictEqual(fiche.lostConsecutiveDaily, 2, "le Daily reste manqué");
    assert.strictEqual(reponses.length, 1);
    assert.ok(reponses[0].content.includes("jeton de rattrapage"), reponses[0].content);
  } finally {
    configServeur.configServeur = lectureServeur;
  }
});

test("Falconix coupés : un jeton de rattrapage paie quand même la récupération", async () => {
  const lectureServeur = configServeur.configServeur;
  configServeur.configServeur = async () => ({ falconixActif: false });
  try {
    fiche = nouvelleFiche({ lostConsecutiveDaily: 2, falconix: 5, jetonsRattrapage: 1 });
    configuration = { falconixActif: false };
    const reponses = [];
    await daily.payerRecuperationFalconix(fauxInteraction(reponses));
    assert.strictEqual(fiche.jetonsRattrapage, 0, "le jeton est consommé");
    assert.strictEqual(fiche.falconix, 5, "les Falconix ne sont pas débités");
    assert.strictEqual(fiche.lostConsecutiveDaily, 0, "le Daily est récupéré");
    assert.ok(reponses.some((reponse) => reponse.type === "editReply"), "la carte de récupération est affichée");
  } finally {
    configServeur.configServeur = lectureServeur;
  }
});

test("l'écran du Daily grise les boutons Falconix quand ils sont coupés sur le serveur", () => {
  const coupe = daily.construireVueDaily({ dailyChannelName: "daily", falconixActif: false, dailyFalconixActif: true, dailyFalconixTaux: 8 });
  assert.ok(coupe.components[1].components.every((bouton) => bouton.data.disabled === true), "les deux boutons sont grisés");
  assert.ok(coupe.embeds[0].data.description.includes("sur ce serveur"), coupe.embeds[0].data.description);

  const active = daily.construireVueDaily({ dailyChannelName: "daily", falconixActif: true, dailyFalconixActif: true, dailyFalconixTaux: 8 });
  assert.ok(active.components[1].components.every((bouton) => !bouton.data.disabled), "les boutons restent utilisables");
  assert.ok(active.embeds[0].data.description.includes("8 %"), active.embeds[0].data.description);
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    fiche = null;
    configuration = null;
    ecritures = [];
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
