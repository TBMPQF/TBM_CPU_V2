"use strict";
// Pertes d'XP au chifoumi (commands/fun/chifoumi.js) et correction du niveau (utils/pertesXp.js) : une perte qui fait redescendre
// le niveau le recalcule, change le rôle de niveau et est journalisée ; sans descente, rien n'est écrit ni annoncé.
// Lancement : node tests/test-niveaux-pertes.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const faux = require(path.join(__dirname, "outils-niveaux.js"));
const pertesXp = require(path.join(__dirname, "..", "utils", "pertesXp.js"));
const chifoumi = require(path.join(__dirname, "..", "commands", "fun", "chifoumi.js"));

const SERVEUR = "100000000000000001";
const SALON_LOG = "100000000000000009";

const roles = [
  { id: "R0_1", name: "Niveau 1" }, { id: "R0_2", name: "Niveau 2" }, { id: "R0_5", name: "Niveau 5" }, { id: "R0_10", name: "Niveau 10" },
];
const configRoles = {
  0: { 1: ["R0_1", "Niveau 1"], 2: ["R0_2", "Niveau 2"], 5: ["R0_5", "Niveau 5"], 10: ["R0_10", "Niveau 10"] },
};

const base = faux.installerUtilisateurs();
faux.installerRoles(configRoles);
faux.installerConfigServeur(SALON_LOG);

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Joue une fois au chifoumi. `hasard` remplace Math.random : 0,99 donne toujours « ciseaux » au bot.
async function jouer({ choix, mise, hasard, membreId, membreRoles = [] }) {
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, membreRoles, { id: membreId, nom: `joueur${membreId.slice(-2)}` });
  const reponses = [];
  const interaction = {
    guild: serveur,
    member: membre,
    user: membre.user,
    client: { channels: { cache: serveur.channels.cache, fetch: async () => null } },
    options: { getString: () => choix, getInteger: () => mise },
    deferReply: async () => { reponses.push({ type: "defer" }); return {}; },
    editReply: async (options) => {
      reponses.push({ type: "editReply", ...(typeof options === "string" ? { content: options } : options) });
      return { delete: async () => {} };
    },
  };
  const original = Math.random;
  Math.random = () => hasard;
  try {
    await chifoumi.execute(interaction);
  } finally {
    Math.random = original;
  }
  return { reponses, salon, membre };
}

function fiche(userID, surcharges) {
  const doc = { userID, serverID: SERVEUR, username: "tester", prestige: 0, level: 0, xp: 0, careerXP: 0, ...surcharges };
  base.docs.push(doc);
  return doc;
}

test("correction : une perte qui fait passer le niveau 10 à 9 écrit le niveau, change le rôle et journalise la descente", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000002", { level: 10, xp: 9500, careerXP: 9500 });
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, ["R0_10"]);

  const descente = await pertesXp.corrigerNiveauApresPerte(serveur, membre, { ...doc }, { auteur: membre.user, detail: "Pari perdu" });

  assert.deepStrictEqual({ avant: descente.niveauAvant, apres: descente.niveauApres }, { avant: 10, apres: 9 });
  assert.strictEqual(doc.level, 9);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_5"]);
  const embed = salon.messages[0].embeds[0];
  assert.strictEqual(embed.data.title, "Descente de niveau");
  assert.strictEqual(faux.champ(embed, "Niveau"), "`10` → `9`");
  assert.strictEqual(faux.champ(embed, "Rôle de niveau"), "Niveau 5 (attribué)");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "Niveau 10");
});

test("correction : sans descente (niveau inchangé), rien n'est écrit ni journalisé", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000002", { level: 10, xp: 10400, careerXP: 10400 });
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, ["R0_10"]);
  const ecrituresAvant = base.ecritures;

  const descente = await pertesXp.corrigerNiveauApresPerte(serveur, membre, { ...doc }, {});

  assert.strictEqual(descente, null);
  assert.strictEqual(base.ecritures, ecrituresAvant, "aucune écriture");
  assert.strictEqual(salon.messages.length, 0);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_10"]);
});

test("correction : si l'XP a encore bougé pendant la correction, rien n'est touché", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000002", { level: 10, xp: 9600, careerXP: 9600 });
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, ["R0_10"]);

  // La correction travaille sur une XP de 9 500 déjà dépassée en base (9 600) : l'écriture conditionnelle ne passe pas.
  const descente = await pertesXp.corrigerNiveauApresPerte(serveur, membre, { ...doc, xp: 9500 }, {});

  assert.strictEqual(descente, null);
  assert.strictEqual(doc.level, 10);
  assert.strictEqual(salon.messages.length, 0);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_10"]);
});

test("chifoumi perdu à 1 000 XP au niveau 10 : niveau 9, rôle changé, message et journal, solde et miroir justes", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000003", { level: 10, xp: 10500, careerXP: 10500 });
  const { reponses, salon, membre } = await jouer({ choix: "feuille", mise: 1000, hasard: 0.99, membreId: "100000000000000003", membreRoles: ["R0_10"] });

  assert.strictEqual(doc.xp, 9500);
  assert.strictEqual(doc.careerXP, 9500, "le miroir careerXP suit la perte");
  assert.strictEqual(doc.level, 9);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_5"]);
  const reponse = reponses.find((r) => r.type === "editReply" && r.content);
  assert.ok(reponse && reponse.content.includes("redescends au niveau `9`"), reponse?.content);
  assert.strictEqual(faux.champ(salon.messages[0].embeds[0], "Niveau"), "`10` → `9`");
});

test("chifoumi perdu sans changer de palier : pas de message de descente, pas de journal", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000004", { level: 10, xp: 10500, careerXP: 10500 });
  const { reponses, salon } = await jouer({ choix: "feuille", mise: 100, hasard: 0.99, membreId: "100000000000000004", membreRoles: ["R0_10"] });

  assert.strictEqual(doc.xp, 10400);
  assert.strictEqual(doc.level, 10);
  assert.strictEqual(salon.messages.length, 0);
  const reponse = reponses.find((r) => r.type === "editReply");
  assert.strictEqual(reponse.content, undefined, "aucun texte de descente");
});

test("chifoumi gagné : l'XP et le miroir montent de la mise, le niveau ne change pas", async () => {
  base.docs.length = 0;
  const doc = fiche("100000000000000005", { level: 10, xp: 10500, careerXP: 10500 });
  const { salon } = await jouer({ choix: "pierre", mise: 200, hasard: 0.99, membreId: "100000000000000005", membreRoles: ["R0_10"] });

  assert.strictEqual(doc.xp, 10700);
  assert.strictEqual(doc.careerXP, 10700);
  assert.strictEqual(doc.level, 10);
  assert.strictEqual(salon.messages.length, 0);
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
  // Le chifoumi programme la suppression de son image dans 30 s : on ne garde pas le processus ouvert pour ça.
  process.exit(process.exitCode ?? 0);
}

executerTests();
