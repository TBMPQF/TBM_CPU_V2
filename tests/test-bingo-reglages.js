"use strict";
// Réglages du bingo (écran Bingo de /setconfig) : valeurs par défaut, indices, délais selon la durée, plage,
// heures de silence à Paris, durée affichée, et écran : cinq lignes au plus, identifiants uniques.
// Lancement : node tests/test-bingo-reglages.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé et Mongoose ne se connecte pas.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { ComponentType } = require("discord.js");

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

const reglages = require(path.join(RACINE, "utils", "bingoReglages.js"));
const { construireEcranBingo } = require(path.join(RACINE, "utils", "bingoEcran.js"));
const Bingo = require(path.join(RACINE, "models", "bingo.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const { generateNextAllowedBingo } = require(path.join(RACINE, "bingoFunctions.js"));
const interactionsBingo = require(path.join(RACINE, "interactions", "bingo.js"));

const {
  ETAT_DB, lireReglages, valeurSuivante, intervalleFrequence, construireIndices, estSilence, heureParis, formaterDuree,
} = reglages;
const TOUS = ["parite", "moitie", "tranche", "proche"];
const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}
function lignesDe(ecran) {
  return ecran.components.map((ligne) => ligne.toJSON());
}

test("réglages par défaut : une base sans réglage garde le bingo d'avant", () => {
  const attendu = { indices: TOUS, frequence: "2a5", dureeMinutes: 5, plage: 500, xpParticipation: 250, roleID: null };
  assert.deepStrictEqual(lireReglages(undefined), attendu);
  assert.deepStrictEqual(lireReglages({}), attendu);
});

test("valeurs invalides : retour au défaut ; une liste d'indices vide reste vide", () => {
  const lu = lireReglages({ frequence: "mois", dureeMinutes: 7, plage: 42, xpParticipation: 999, indices: ["inconnu"], roleID: "" });
  assert.strictEqual(lu.frequence, "2a5");
  assert.strictEqual(lu.dureeMinutes, 5);
  assert.strictEqual(lu.plage, 500);
  assert.strictEqual(lu.xpParticipation, 250);
  assert.deepStrictEqual(lu.indices, TOUS, "une liste sans aucune valeur connue revient au défaut");
  assert.strictEqual(lu.roleID, null);
  assert.deepStrictEqual(lireReglages({ indices: [] }).indices, [], "une liste vide reste vide : aucun indice");
});

test("cycles : chaque clic passe à la valeur suivante, et revient au début", () => {
  assert.strictEqual(valeurSuivante("frequence", "2a5"), "quotidienne");
  assert.strictEqual(valeurSuivante("frequence", "hebdo"), "2a5");
  assert.strictEqual(valeurSuivante("dureeMinutes", 5), 10);
  assert.strictEqual(valeurSuivante("dureeMinutes", 10), 3);
  assert.strictEqual(valeurSuivante("plage", 1000), 100);
  assert.strictEqual(valeurSuivante("xpParticipation", 0), 100);
  assert.strictEqual(valeurSuivante("xpParticipation", 1000), 0);
});

test("fréquences : 2 à 5 jours, chaque jour, chaque semaine", () => {
  assert.deepStrictEqual(intervalleFrequence("2a5"), { min: 2, max: 5 });
  assert.deepStrictEqual(intervalleFrequence("quotidienne"), { min: 1, max: 1 });
  assert.deepStrictEqual(intervalleFrequence("hebdo"), { min: 7, max: 7 });
});

test("indices par défaut : quatre indices à 1, 2, 3 et 4 minutes, numérotés de 1 à 4", () => {
  const indices = construireIndices({ nombre: 251, plage: 500, dureeMs: 300000, indices: TOUS, meilleure: () => null });
  assert.deepStrictEqual(indices.map((indice) => indice.delay), [60000, 120000, 180000, 240000]);
  assert.ok(indices[0].make().includes("𝐈ndice 1 : le nombre mystère est **impair**."));
  assert.ok(indices[1].make().includes("𝐈ndice 2 : le nombre mystère est entre **251** et **500**."));
  assert.ok(indices[2].make().includes("𝐈ndice 3 : le nombre mystère est entre **`251`** et **`300`**."));
  assert.strictEqual(indices[3].make(), null, "sans proposition, pas d'indice « plus proche »");
});

test("indice « plus proche » : sens de la meilleure proposition", () => {
  const plusGrand = construireIndices({ nombre: 251, plage: 500, dureeMs: 300000, indices: ["proche"], meilleure: () => ({ guess: 200 }) });
  assert.ok(plusGrand[0].make().includes("**`200`**"));
  assert.ok(plusGrand[0].make().includes("**plus grand**"));
  const plusPetit = construireIndices({ nombre: 251, plage: 500, dureeMs: 300000, indices: ["proche"], meilleure: () => ({ guess: 300 }) });
  assert.ok(plusPetit[0].make().includes("**plus petit**"));
});

test("indices choisis : seuls ceux-là partent, numérotés à la suite, avec leur délai d'origine", () => {
  const choisis = construireIndices({ nombre: 251, plage: 500, dureeMs: 300000, indices: ["tranche", "proche"], meilleure: () => null });
  assert.deepStrictEqual(choisis.map((indice) => indice.delay), [180000, 240000]);
  assert.ok(choisis[0].make().startsWith("💡**丨**𝐈ndice 1 : le nombre mystère est entre"));
  assert.strictEqual(choisis[1].make(), null);
  assert.deepStrictEqual(
    construireIndices({ nombre: 251, plage: 500, dureeMs: 300000, indices: [], meilleure: () => null }),
    [],
    "aucun indice coché : aucun indice",
  );
});

test("durée : les indices suivent la manche (un cinquième, deux cinquièmes…)", () => {
  const sur3 = construireIndices({ nombre: 1, plage: 500, dureeMs: 180000, indices: TOUS, meilleure: () => null });
  assert.deepStrictEqual(sur3.map((indice) => indice.delay), [36000, 72000, 108000, 144000]);
  const sur10 = construireIndices({ nombre: 1, plage: 500, dureeMs: 600000, indices: TOUS, meilleure: () => null });
  assert.deepStrictEqual(sur10.map((indice) => indice.delay), [120000, 240000, 360000, 480000]);
});

test("plage de 100 : moitiés de 50 et tranches de 10", () => {
  const indices = construireIndices({ nombre: 37, plage: 100, dureeMs: 300000, indices: ["moitie", "tranche"], meilleure: () => null });
  assert.ok(indices[0].make().includes("entre **1** et **50**"));
  assert.ok(indices[1].make().includes("entre **`31`** et **`40`**"));
});

test("silence : aucune manche entre 0 h et 7 h à Paris, en hiver comme en été", () => {
  const cas = [
    ["2026-12-19T23:30:00Z", true],
    ["2026-12-20T06:59:00Z", false],
    ["2026-12-20T05:30:00Z", true],
    ["2026-07-01T04:30:00Z", true],
    ["2026-07-01T05:30:00Z", false],
    ["2026-07-01T22:00:00Z", true],
  ];
  for (const [iso, attendu] of cas) {
    assert.strictEqual(estSilence(new Date(iso)), attendu, `${iso} : ${heureParis(new Date(iso))} h à Paris`);
  }
});

test("durée affichée : « 45 s », « 2 min », « 1 min 12 s »", () => {
  assert.strictEqual(formaterDuree(45), "45 s");
  assert.strictEqual(formaterDuree(120), "2 min");
  assert.strictEqual(formaterDuree(72), "1 min 12 s");
  assert.strictEqual(formaterDuree(null), "0 s");
});

test("base : l'ID du salon du bingo est un champ du serveur (il était retiré à chaque écriture)", () => {
  assert.ok(ServerConfig.schema.path("bingoChannelID"), "bingoChannelID doit figurer dans le schéma");
});

test("base : une nouvelle configuration reçoit les réglages par défaut", () => {
  const doc = new Bingo({ serverID: "1", serverName: "S" });
  assert.deepStrictEqual(Array.from(doc.indices), TOUS);
  assert.strictEqual(doc.frequence, "2a5");
  assert.strictEqual(doc.dureeMinutes, 5);
  assert.strictEqual(doc.plage, 500);
  assert.strictEqual(doc.xpParticipation, 250);
  assert.strictEqual(doc.roleID, null);
  assert.deepStrictEqual(Array.from(doc.historique), []);
});

test("écran actif : cinq lignes au plus, identifiants uniques, réglages et historique affichés", () => {
  const ecran = construireEcranBingo({
    serverConfig: null,
    bingoDoc: {
      etat: ETAT_DB.ACTIF, bingoChannelName: "bingo", indices: ["parite"], frequence: "hebdo",
      dureeMinutes: 10, plage: 1000, xpParticipation: 0, roleID: "123",
      historique: [{ date: new Date("2026-12-19T10:00:00Z"), gagnantID: "42", numero: 512, tempsSecondes: 72, participants: 3 }],
    },
  });
  const lignes = lignesDe(ecran);
  assert.strictEqual(lignes.length, 5, "cinq lignes : actions, indices, réglages, rôle, navigation");
  const ids = lignes.flatMap((ligne) => ligne.components.map((composant) => composant.custom_id));
  assert.ok(ids.every((id) => id.length <= 100), "identifiants de 100 caractères au plus");
  assert.strictEqual(new Set(ids).size, ids.length, "identifiants uniques");
  assert.strictEqual(lignes[0].components[0].custom_id, "BINGO_DISABLE");
  assert.ok(!lignes[0].components[1].disabled, "Lancer une manche disponible : bingo actif et salon défini");
  assert.strictEqual(lignes[1].components[0].type, ComponentType.StringSelect);
  assert.strictEqual(lignes[1].components[0].min_values, 0);
  assert.strictEqual(lignes[1].components[0].max_values, 4);
  assert.deepStrictEqual(lignes[1].components[0].options.filter((option) => option.default).map((option) => option.value), ["parite"]);
  assert.deepStrictEqual(
    lignes[2].components.map((composant) => composant.label),
    ["Fréquence : chaque semaine", "Durée : 10 min", "Plage : 1 à 1000", "XP participants : aucune", "Retirer le rôle"],
  );
  assert.ok(!lignes[2].components[4].disabled, "un rôle est réglé : on peut le retirer");
  assert.strictEqual(lignes[3].components[0].type, ComponentType.RoleSelect);
  assert.strictEqual(lignes[3].components[0].custom_id, "BINGO_ROLE_SELECT");
  const description = ecran.embeds[0].data.description;
  assert.ok(description.includes("<@&123>") && description.includes("<@42>") && description.includes("512"), "rôle, gagnant et numéro affichés");
});

test("écran inactif ou sans salon : Activer en premier, Lancer une manche désactivé", () => {
  const inactif = lignesDe(construireEcranBingo({ serverConfig: null, bingoDoc: { etat: "inactif" } }));
  assert.strictEqual(inactif[0].components[0].custom_id, "BINGO_PUSH");
  assert.strictEqual(inactif[0].components[1].disabled, true);
  assert.strictEqual(inactif[2].components[4].disabled, true, "pas de rôle : rien à retirer");
  const sansSalon = lignesDe(construireEcranBingo({ serverConfig: null, bingoDoc: { etat: ETAT_DB.ACTIF } }));
  assert.strictEqual(sansSalon[0].components[1].disabled, true, "pas de salon : pas de manche");
});

test("réglages lus sur un document Mongoose : tableau d'indices copié, défauts appliqués", () => {
  assert.deepStrictEqual(lireReglages(new Bingo({ serverID: "1", serverName: "S" })).indices, TOUS);
  assert.deepStrictEqual(lireReglages(new Bingo({ serverID: "1", serverName: "S", indices: [] })).indices, []);
});

test("prochaine manche : une fréquence fixe qui tombe en silence sort du silence sans boucler", () => {
  const maintenant = Date.now;
  Date.now = () => Date.parse("2026-12-20T02:00:00Z"); // 03 h à Paris : en silence
  try {
    const prochaine = generateNextAllowedBingo(1, 1);
    assert.strictEqual(estSilence(prochaine), false);
    assert.strictEqual(heureParis(prochaine), 7, "la manche tombe à 7 h, à la fin du silence");
  } finally {
    Date.now = maintenant;
  }
});

test("prochaine manche : un intervalle aléatoire ne tombe jamais en silence", () => {
  for (let essai = 0; essai < 200; essai += 1) {
    assert.strictEqual(estSilence(generateNextAllowedBingo(2, 5)), false);
  }
});

// Remplace temporairement des méthodes de modèle, puis les remet en place (même en cas d'erreur).
async function avecFaux(remplacements, fonction) {
  const sauvegarde = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  remplacements.forEach(([objet, methode, faux]) => { objet[methode] = faux; });
  try {
    return await fonction();
  } finally {
    sauvegarde.forEach(([objet, methode, original]) => { objet[methode] = original; });
  }
}

function interactionBingo({ customId, values = [] }) {
  const appels = { update: [], reply: [] };
  return {
    appels,
    customId,
    values,
    guild: { id: "42", name: "Serveur test" },
    update: async (payload) => { appels.update.push(payload); return payload; },
    reply: async (payload) => { appels.reply.push(payload); return payload; },
  };
}

function fauxBingo(ecritures, lu = {}) {
  return [
    [Bingo, "findOne", () => ({ lean: async () => lu })],
    [Bingo, "updateOne", async (filtre, miseAJour) => { ecritures.push(miseAJour); return {}; }],
    [ServerConfig, "findOne", () => ({ lean: async () => null })],
  ];
}

test("réglages : un bouton fait tourner sa valeur, enregistre, et redessine l'écran", async () => {
  const ecritures = [];
  const interaction = interactionBingo({ customId: "BINGO_REGLAGE_plage" });
  await avecFaux(fauxBingo(ecritures, { plage: 500 }), () => interactionsBingo.cyclerReglageBingo(interaction));
  assert.deepStrictEqual(ecritures, [{ $set: { serverName: "Serveur test", plage: 1000 } }]);
  assert.strictEqual(interaction.appels.update.length, 1);
  assert.strictEqual(interaction.appels.update[0].components.length, 5);
});

test("réglages : un bouton inconnu ne change rien et répond en privé", async () => {
  const ecritures = [];
  const interaction = interactionBingo({ customId: "BINGO_REGLAGE_inconnu" });
  await avecFaux(fauxBingo(ecritures), () => interactionsBingo.cyclerReglageBingo(interaction));
  assert.strictEqual(ecritures.length, 0);
  assert.strictEqual(interaction.appels.reply.length, 1);
  assert.strictEqual(interaction.appels.update.length, 0);
});

test("indices : les cases cochées sont enregistrées ; aucune case cochée donne une liste vide", async () => {
  const ecritures = [];
  await avecFaux(fauxBingo(ecritures), () => interactionsBingo.changerIndicesBingo(
    interactionBingo({ customId: "BINGO_INDICES", values: ["parite", "proche", "bidon"] }),
  ));
  await avecFaux(fauxBingo(ecritures), () => interactionsBingo.changerIndicesBingo(
    interactionBingo({ customId: "BINGO_INDICES", values: [] }),
  ));
  assert.deepStrictEqual(ecritures, [
    { $set: { serverName: "Serveur test", indices: ["parite", "proche"] } },
    { $set: { serverName: "Serveur test", indices: [] } },
  ]);
});

test("rôle : le rôle choisi est enregistré, puis retiré", async () => {
  const ecritures = [];
  await avecFaux(fauxBingo(ecritures), () => interactionsBingo.changerRoleBingo(
    interactionBingo({ customId: "BINGO_ROLE_SELECT", values: ["555"] }),
  ));
  await avecFaux(fauxBingo(ecritures), () => interactionsBingo.retirerRoleBingo(
    interactionBingo({ customId: "BINGO_ROLE_RETIRER" }),
  ));
  assert.deepStrictEqual(ecritures, [
    { $set: { serverName: "Serveur test", roleID: "555" } },
    { $set: { serverName: "Serveur test", roleID: null } },
  ]);
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      console.log(`✔ ${nom}`);
    } catch (erreur) {
      echecs += 1;
      console.log(`✘ ${nom}\n  ${erreur.message}`);
    }
  }
  console.log(`\n${tests.length - echecs}/${tests.length} tests réussis`);
  if (echecs > 0) process.exitCode = 1;
}

executerTests();
