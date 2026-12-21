"use strict";
// Récupération du Daily payée en XP (interactions/daily.js, payerRecuperationCarriere) : le solde est l'XP totale réelle, une perte
// peut faire redescendre le prestige et le niveau, le rôle de niveau suit, et le journal donne le statut avant et après.
// Lancement : node tests/test-niveaux-recuperation.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const faux = require(path.join(__dirname, "outils-niveaux.js"));
const daily = require(path.join(__dirname, "..", "interactions", "daily.js"));

const SERVEUR = "100000000000000001";
const MEMBRE = "100000000000000002";
const SALON_LOG = "100000000000000009";
const HEURE = 60 * 60 * 1000;

const roles = [
  { id: "R0_1", name: "Niveau 1" }, { id: "R0_2", name: "Niveau 2" }, { id: "R0_5", name: "Niveau 5" }, { id: "R0_10", name: "Niveau 10" },
  { id: "R1_1", name: "Prestige 1 · Niveau 1" }, { id: "R1_2", name: "Prestige 1 · Niveau 2" }, { id: "R1_5", name: "Prestige 1 · Niveau 5" },
];
const configRoles = {
  0: { 1: ["R0_1", "Niveau 1"], 2: ["R0_2", "Niveau 2"], 5: ["R0_5", "Niveau 5"], 10: ["R0_10", "Niveau 10"] },
  1: { 1: ["R1_1", "Prestige 1 · Niveau 1"], 2: ["R1_2", "Prestige 1 · Niveau 2"], 5: ["R1_5", "Prestige 1 · Niveau 5"] },
};

const base = faux.installerUtilisateurs();
faux.installerRoles(configRoles);
faux.installerConfigServeur(SALON_LOG);

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

function nouvelleFiche(surcharges = {}) {
  return {
    userID: MEMBRE, serverID: SERVEUR, username: "tester",
    xp: 0, careerXP: 0, level: 0, prestige: 0,
    consecutiveDaily: 0, maxDaily: 3, lostConsecutiveDaily: 0,
    malusDaily: 0, malusDuration: 0, falconix: 0, jetonsRattrapage: 0,
    lastDaily: new Date(Date.now() - 100 * HEURE),
    ...surcharges,
  };
}

// Lance une récupération en XP sur `fiche`. `actionApresLecture` : un gain venu d'ailleurs pendant la demande.
async function recuperer(fiche, { membreRoles = [], serveurRoles = roles, actionApresLecture = null } = {}) {
  base.docs.length = 0;
  base.docs.push(fiche);
  base.actionApresLecture = actionApresLecture;
  const salon = faux.fauxSalonLog();
  const serveur = faux.fauxServeur({ id: SERVEUR, roles: serveurRoles, salons: { [SALON_LOG]: salon } });
  const membre = faux.fauxMembre(serveur, membreRoles, { id: MEMBRE });
  const reponses = [];
  await daily.payerRecuperationCarriere(faux.fauxInteraction({ serveur, membre, reponses }));
  return { reponses, salon, membre };
}

const fr = (nombre) => nombre.toLocaleString("fr-FR");

test("prestige perdu : prestige retiré, niveau recalculé, rôle du palier attribué, journal avec statut avant et après", async () => {
  // Prestige 1, niveau 2 : XP totale 260 600. Coût pour 3 jours : 1 435. Il reste 259 165, soit le prestige 0 au niveau 50.
  const fiche = nouvelleFiche({ prestige: 1, level: 2, xp: 500, careerXP: 260600, lostConsecutiveDaily: 3 });
  const { reponses, salon, membre } = await recuperer(fiche, { membreRoles: ["R1_2"] });

  assert.strictEqual(fiche.prestige, 0);
  assert.strictEqual(fiche.level, 50);
  assert.strictEqual(fiche.xp, 259165);
  assert.strictEqual(fiche.careerXP, 259165, "le miroir careerXP est remis au solde réel");
  assert.strictEqual(fiche.lostConsecutiveDaily, 0);
  assert.strictEqual(fiche.malusDaily, 24, "le malus de la récupération est enregistré");
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_10"], "le rôle du prestige 1 part, celui du palier 10 du prestige 0 arrive");

  const embed = salon.messages[0].embeds[0];
  assert.strictEqual(faux.champ(embed, "Statut avant"), "Prestige `1` • Niveau `2`");
  assert.strictEqual(faux.champ(embed, "Statut après"), "Prestige `0` • Niveau `50`");
  assert.strictEqual(faux.champ(embed, "Descente"), "Prestige `1` → `0`");
  assert.strictEqual(faux.champ(embed, "Rôle de niveau"), "Niveau 10 (attribué)");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "Prestige 1 · Niveau 2");
  // Le champ est encadré de backticks, comme les autres valeurs du journal.
  assert.strictEqual(faux.champ(embed, "Solde XP"), "`" + `${fr(260600)} → ${fr(259165)}` + "`");

  const reponse = reponses.find((r) => r.type === "editReply" && r.content);
  assert.ok(reponse && reponse.content.includes("Prestige `1` → `0`"), reponse?.content);
});

test("niveau perdu dans le même prestige : le rôle du palier inférieur remplace l'ancien, journal et réponse à jour", async () => {
  // Niveau 10, 10 500 XP. Coût pour 5 jours au niveau 10 : 2 400. Il reste 8 100 XP : niveau 9.
  const fiche = nouvelleFiche({ prestige: 0, level: 10, xp: 10500, careerXP: 10500, lostConsecutiveDaily: 5 });
  const { reponses, salon, membre } = await recuperer(fiche, { membreRoles: ["R0_10"] });

  assert.strictEqual(fiche.level, 9);
  assert.strictEqual(fiche.xp, 8100);
  assert.strictEqual(fiche.prestige, 0);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_5"]);

  const embed = salon.messages[0].embeds[0];
  assert.strictEqual(faux.champ(embed, "Descente"), "Niveau `10` → `9`");
  assert.strictEqual(faux.champ(embed, "Rôle de niveau"), "Niveau 5 (attribué)");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "Niveau 10");
  const reponse = reponses.find((r) => r.type === "editReply" && r.content);
  assert.ok(reponse && reponse.content.includes("Niveau `10` → `9`"), reponse?.content);
});

test("niveau 0 atteint au prestige 0 : aucun rôle de niveau, et le palier 1 n'est pas attribué à tort", async () => {
  // Niveau 2, 450 XP. Coût pour 1 jour au niveau 2 : 416. Il reste 34 XP : niveau 0.
  const fiche = nouvelleFiche({ prestige: 0, level: 2, xp: 450, careerXP: 450, lostConsecutiveDaily: 1 });
  const { salon, membre } = await recuperer(fiche, { membreRoles: ["R0_2"] });

  assert.strictEqual(fiche.level, 0);
  assert.strictEqual(fiche.xp, 34);
  assert.deepStrictEqual([...membre.roles.cache.keys()], []);
  const embed = salon.messages[0].embeds[0];
  assert.strictEqual(faux.champ(embed, "Statut après"), "Prestige `0` • Niveau `0`");
  assert.strictEqual(faux.champ(embed, "Rôle de niveau"), "aucun (pas de rôle configuré pour ce niveau)");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "Niveau 2");
});

test("un ancien document sans careerXP peut payer : le solde est calculé depuis son XP et le miroir est remis à jour", async () => {
  const fiche = nouvelleFiche({ prestige: 0, level: 5, xp: 2000, lostConsecutiveDaily: 2 });
  delete fiche.careerXP;
  const { reponses } = await recuperer(fiche, { membreRoles: [] });

  assert.strictEqual(fiche.xp, 1120, "2 000 XP moins 880 de coût");
  assert.strictEqual(fiche.level, 3);
  assert.strictEqual(fiche.careerXP, 1120);
  assert.ok(reponses.some((r) => r.type === "editReply" && r.files), "la carte de réussite est envoyée");
  assert.ok(!reponses.some((r) => typeof r.content === "string" && r.content.includes("Solde insuffisant")));
});

test("un message gagné pendant la demande refuse la récupération : rien n'est débité, rien n'est journalisé", async () => {
  const fiche = nouvelleFiche({ prestige: 0, level: 5, xp: 2000, careerXP: 2000, lostConsecutiveDaily: 2 });
  const { reponses, salon } = await recuperer(fiche, {
    actionApresLecture: () => { fiche.xp += 100; fiche.careerXP += 100; },
  });

  assert.strictEqual(fiche.xp, 2100, "le gain du message n'est pas écrasé");
  assert.strictEqual(fiche.lostConsecutiveDaily, 2, "le Daily manqué reste récupérable");
  assert.strictEqual(fiche.consecutiveDaily, 0);
  assert.strictEqual(salon.messages.length, 0);
  const refus = reponses.find((r) => r.type === "editReply" && typeof r.content === "string");
  assert.ok(refus && refus.content.includes("solde vient de changer"), refus?.content);
});

test("une récupération sans descente : niveau inchangé, pas de texte de descente ni d'échec", async () => {
  // Niveau 15, 25 000 XP. Coût pour 1 jour au niveau 15 : 512. Il reste 24 488 : toujours niveau 15.
  const fiche = nouvelleFiche({ prestige: 0, level: 15, xp: 25000, careerXP: 25000, lostConsecutiveDaily: 1 });
  const { reponses, salon, membre } = await recuperer(fiche, { membreRoles: ["R0_10"] });

  assert.strictEqual(fiche.level, 15);
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_10"], "le rôle du palier 10 reste le bon");
  const embed = salon.messages[0].embeds[0];
  assert.strictEqual(faux.champ(embed, "Descente"), "Non");
  assert.strictEqual(faux.champ(embed, "Rôles retirés"), "aucun");
  assert.strictEqual(faux.champ(embed, "⚠️ Échecs"), undefined);
  const reponse = reponses.find((r) => r.type === "editReply" && r.files);
  assert.strictEqual(reponse.content, undefined, "aucun texte si rien n'a baissé");
});

test("un palier que le bot ne peut pas attribuer : la récupération est faite, l'échec est dans le journal et la réponse", async () => {
  const fiche = nouvelleFiche({ prestige: 1, level: 2, xp: 500, careerXP: 260600, lostConsecutiveDaily: 3 });
  const serveurRoles = roles.map((r) => (r.id === "R0_10" ? { ...r, editable: false } : r));
  const { reponses, salon, membre } = await recuperer(fiche, { membreRoles: ["R1_2"], serveurRoles });

  assert.strictEqual(fiche.prestige, 0, "l'état est bien mis à jour malgré l'échec de rôle");
  assert.strictEqual(fiche.level, 50);
  assert.ok(!membre.roles.cache.has("R1_2"), "l'ancien rôle est retiré");
  assert.ok(!membre.roles.cache.has("R0_10"));
  const embed = salon.messages[0].embeds[0];
  assert.ok(faux.champ(embed, "Rôle de niveau").includes("non attribué"), faux.champ(embed, "Rôle de niveau"));
  assert.ok(faux.champ(embed, "⚠️ Échecs").includes("attribution impossible"), faux.champ(embed, "⚠️ Échecs"));
  const reponse = reponses.find((r) => r.type === "editReply" && r.content);
  assert.ok(reponse.content.includes("rôles n'ont pas pu être mis à jour"), reponse.content);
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
