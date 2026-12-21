"use strict";
// Malus du Daily (interactions/daily.js, reclamerDailyXP) : le malus est retiré en entier. Ce qui dépasse le gain du jour sort du
// solde, le niveau et le prestige suivent, le rôle de niveau est celui de /setconfig et la descente est journalisée. Un malus
// inférieur au gain ne change ni le niveau ni le prestige.
// Lancement : node tests/test-daily-malus.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const faux = require(path.join(__dirname, "outils-niveaux.js"));
const daily = require(path.join(__dirname, "..", "interactions", "daily.js"));

const SERVEUR = "100000000000000001";
const MEMBRE = "100000000000000002";
const SALON_LOG = "100000000000000009";
const HEURE = 60 * 60 * 1000;

const roles = [
  { id: "R0_5", name: "Niveau 5" }, { id: "R0_10", name: "Niveau 10" },
  { id: "R1_1", name: "Prestige 1 · Niveau 1" },
];
const configRoles = {
  0: { 5: ["R0_5", "Niveau 5"], 10: ["R0_10", "Niveau 10"] },
  1: { 1: ["R1_1", "Prestige 1 · Niveau 1"] },
};

const base = faux.installerUtilisateurs();
faux.installerRoles(configRoles);
faux.installerConfigServeur(SALON_LOG);

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Daily de 200 XP (série de 3 jours, donc 4 après la réclamation : pas de bonus de semaine).
function nouvelleFiche(surcharges = {}) {
  return {
    userID: MEMBRE, serverID: SERVEUR, username: "tester",
    xp: 0, careerXP: 0, level: 0, prestige: 0,
    consecutiveDaily: 3, maxDaily: 3, lostConsecutiveDaily: 0,
    malusDaily: 0, malusDuration: 0, falconix: 0, jetonsRattrapage: 0,
    lastDaily: new Date(Date.now() - 30 * HEURE),
    ...surcharges,
  };
}

// Réclame le Daily de `fiche` pour un membre portant `membreRoles`.
async function reclamer(fiche, membreRoles = []) {
  base.docs.length = 0;
  base.docs.push(fiche);
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, membreRoles, { id: MEMBRE });
  const reponses = [];
  const bot = { channels: { cache: serveur.channels.cache } };
  await daily.reclamerDailyXP(faux.fauxInteraction({ serveur, membre, reponses }), bot);
  return { reponses, salon, membre };
}

// Embed « Descente de niveau » envoyé au journal, s'il y en a un.
function embedDescente(salon) {
  return salon.messages.map((message) => message.embeds?.[0]).find((embed) => embed?.data?.title === "Descente de niveau");
}

test("un malus inférieur au gain du jour : le solde suit le gain moins le malus, sans descente", async () => {
  const fiche = nouvelleFiche({ xp: 1000, careerXP: 1000, level: 3, malusDaily: 50, malusDuration: 2 });
  const { reponses, salon } = await reclamer(fiche);
  assert.strictEqual(fiche.xp, 1150, "200 XP gagnées, 50 XP de malus");
  assert.strictEqual(fiche.careerXP, 1150, "le miroir suit le solde");
  assert.strictEqual(fiche.level, 3, "le niveau ne bouge pas");
  assert.strictEqual(fiche.malusDuration, 1, "un Daily consomme une journée de malus");
  assert.strictEqual(reponses[0].content, undefined, "aucun texte de descente dans la réponse");
  assert.strictEqual(embedDescente(salon), undefined, "rien à journaliser comme descente");
});

test("un malus supérieur au gain fait baisser le niveau : rôle de niveau, journal et réponse", async () => {
  // Niveau 10 à 10 050 XP. Daily de 200 XP, malus de 300 : 9 950 XP, soit le niveau 9.
  const fiche = nouvelleFiche({ xp: 10050, careerXP: 10050, level: 10, malusDaily: 300, malusDuration: 2 });
  const { reponses, salon, membre } = await reclamer(fiche, ["R0_10"]);
  assert.strictEqual(fiche.xp, 9950, "200 XP gagnées, 300 XP de malus");
  assert.strictEqual(fiche.careerXP, 9950, "le miroir suit le solde");
  assert.strictEqual(fiche.level, 9);
  assert.strictEqual(fiche.prestige, 0, "le prestige ne bouge pas");
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_5"], "le palier 10 part, le palier 5 arrive");

  const embed = embedDescente(salon);
  assert.ok(embed, "la descente est journalisée");
  assert.strictEqual(faux.champ(embed, "Niveau"), "`10` → `9`");
  assert.strictEqual(faux.champ(embed, "Prestige"), "`0` (inchangé)");
  assert.strictEqual(faux.champ(embed, "Rôle de niveau"), "Niveau 5 (attribué)");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "Niveau 10");
  assert.strictEqual(reponses[0].content, "📉丨𝐓u redescends : Niveau `10` → `9`.");
});

test("un malus qui ramène sous le seuil du prestige : le prestige baisse et le niveau est recalculé", async () => {
  // Prestige 1 avec 50 XP : 260 150 XP au total. Daily de 200 XP, malus de 300 : 260 050 XP, soit le prestige 0 au niveau 50.
  const fiche = nouvelleFiche({ prestige: 1, xp: 50, careerXP: 260150, level: 1, malusDaily: 300, malusDuration: 2 });
  const { reponses, salon, membre } = await reclamer(fiche, ["R1_1"]);
  assert.strictEqual(fiche.prestige, 0, "le prestige 1 est retiré");
  assert.strictEqual(fiche.level, 50, "260 050 XP correspondent au niveau 50 du prestige 0");
  assert.strictEqual(fiche.xp, 260050);
  assert.strictEqual(fiche.careerXP, 260050);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_10"], "le rôle du prestige 1 part, le palier 10 arrive");

  const embed = embedDescente(salon);
  assert.ok(embed, "la descente est journalisée");
  assert.strictEqual(faux.champ(embed, "Prestige"), "`1` → `0`");
  assert.strictEqual(faux.champ(embed, "Niveau"), "`1` → `50`");
  assert.strictEqual(reponses[0].content, "📉丨𝐓u redescends : Prestige `1` → `0` · Niveau `1` → `50`.");
});

test("le solde ne descend jamais sous zéro, même quand le malus dépasse tout le solde", async () => {
  // Niveau 1 avec 150 XP. Daily de 200 XP, malus de 500 : le solde tombe à zéro, donc niveau 0.
  const fiche = nouvelleFiche({ xp: 150, careerXP: 150, level: 1, malusDaily: 500, malusDuration: 2 });
  const { reponses, salon } = await reclamer(fiche);
  assert.strictEqual(fiche.xp, 0);
  assert.strictEqual(fiche.careerXP, 0);
  assert.strictEqual(fiche.level, 0);
  assert.strictEqual(fiche.prestige, 0);
  assert.ok(reponses[0].embeds[0].data.title.includes("malus dépasse ton bonus"), "la réponse dit que le malus dépasse le bonus");
  assert.strictEqual(reponses[0].content, "📉丨𝐓u redescends : Niveau `1` → `0`.");
  assert.ok(embedDescente(salon), "la descente est journalisée");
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
