"use strict";
// Rôles de niveau (utils/rolesNiveaux.js) et passage de prestige (models/levelUp.js) : un seul rôle de niveau à la fois, le bon
// palier selon le prestige, rien d'attribué au niveau 0, les refus notés dans le rapport, et l'XP totale conservée au passage.
// Lancement : node tests/test-niveaux-roles.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const faux = require(path.join(__dirname, "outils-niveaux.js"));
const { blocPrestige, carriereDerivee, niveauDepuisXp } = require(path.join(__dirname, "..", "utils", "niveaux.js"));
const rolesNiveaux = require(path.join(__dirname, "..", "utils", "rolesNiveaux.js"));

// levelUp reprend configServeur au chargement : on le règle avant de le charger, avec un salon d'annonces.
faux.configServeur.configServeur = async () => ({ implicationsChannelID: "IMP" });
const levelUp = require(path.join(__dirname, "..", "models", "levelUp.js"));

const SERVEUR = "100000000000000001";
const MEMBRE = "100000000000000002";

const roles = [
  { id: "R0_1", name: "Niveau 1" }, { id: "R0_2", name: "Niveau 2" }, { id: "R0_5", name: "Niveau 5" }, { id: "R0_10", name: "Niveau 10" },
  { id: "R1_1", name: "Prestige 1 · Niveau 1" }, { id: "R1_2", name: "Prestige 1 · Niveau 2" }, { id: "R1_5", name: "Prestige 1 · Niveau 5" },
  { id: "R2_10", name: "Prestige 2 · Niveau 10" },
];
const configRoles = {
  0: { 1: ["R0_1", "Niveau 1"], 2: ["R0_2", "Niveau 2"], 5: ["R0_5", "Niveau 5"], 10: ["R0_10", "Niveau 10"] },
  1: { 1: ["R1_1", "Prestige 1 · Niveau 1"], 2: ["R1_2", "Prestige 1 · Niveau 2"], 5: ["R1_5", "Prestige 1 · Niveau 5"] },
  2: { 10: ["R2_10", "Prestige 2 · Niveau 10"] },
};

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

function serveur(rolesServeur = roles, salons = {}) {
  return faux.fauxServeur({ id: SERVEUR, roles: rolesServeur, salons });
}

test("lecture des rôles : format Map, objet et ancien tableau donnent les mêmes paliers, triés", async () => {
  faux.ServerRole.findOne = async () => ({ prestige0Roles: new Map([["10", ["R0_10", "N10"]], ["1", ["R0_1", "N1"]]]) });
  const map = await rolesNiveaux.lireRecompenses(SERVEUR);
  assert.deepStrictEqual(map[0].map((r) => r.level), [1, 10]);

  faux.ServerRole.findOne = async () => ({ prestige0Roles: { 10: ["R0_10", "N10"], 1: ["R0_1", "N1"] } });
  const objet = await rolesNiveaux.lireRecompenses(SERVEUR);
  assert.deepStrictEqual(objet[0].map((r) => r.roleId), ["R0_1", "R0_10"]);

  // Ancien format : index 0 = niveau 1, index 1 = niveau 2, index 2 = niveau 5, index 3 = niveau 10.
  faux.ServerRole.findOne = async () => ({ prestige0Roles: ["R0_1", "R0_2", null, "R0_5"] });
  const tableau = await rolesNiveaux.lireRecompenses(SERVEUR);
  assert.deepStrictEqual(tableau[0].map((r) => [r.level, r.roleId]), [[1, "R0_1"], [2, "R0_2"], [10, "R0_5"]]);
  faux.installerRoles(configRoles);
});

test("le rôle d'un niveau est le palier le plus haut atteint, et rien au niveau 0", () => {
  const paliers = [{ level: 1, roleId: "A" }, { level: 2, roleId: "B" }, { level: 10, roleId: "C" }];
  assert.strictEqual(rolesNiveaux.choisirRecompense(paliers, 0), null);
  assert.strictEqual(rolesNiveaux.choisirRecompense(paliers, 1).roleId, "A");
  assert.strictEqual(rolesNiveaux.choisirRecompense(paliers, 9).roleId, "B");
  assert.strictEqual(rolesNiveaux.choisirRecompense(paliers, 10).roleId, "C");
  assert.strictEqual(rolesNiveaux.choisirRecompense([{ level: 2, roleId: "B" }], 1), null);
});

test("un passage de prestige retire tous les anciens rôles de niveau et ne garde que celui du nouveau palier", async () => {
  faux.installerRoles(configRoles);
  const s = serveur();
  const membre = faux.fauxMembre(s, ["R0_2", "R1_5"]);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 2, niveau: 10 });
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R2_10"]);
  assert.deepStrictEqual(rapport.retires.map((r) => r.id).sort(), ["R0_2", "R1_5"]);
  assert.strictEqual(rapport.ajoute, true);
  assert.deepStrictEqual(rapport.roleVise, { id: "R2_10", nom: "Prestige 2 · Niveau 10" });
  assert.deepStrictEqual(rapport.echecs, []);
});

test("au niveau 0 : l'ancien rôle part, aucun rôle de niveau 1 n'est attribué à tort", async () => {
  faux.installerRoles(configRoles);
  const s = serveur();
  const membre = faux.fauxMembre(s, ["R0_1"]);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 0, niveau: 0 });
  assert.deepStrictEqual([...membre.roles.cache.keys()], []);
  assert.strictEqual(rapport.roleVise, null);
  assert.strictEqual(rolesNiveaux.texteRoleNiveau(rapport), "aucun (pas de rôle configuré pour ce niveau)");
  assert.strictEqual(rolesNiveaux.texteRolesRetires(rapport), "Niveau 1");
});

test("au niveau 7 le membre porte le rôle du palier 5 (le plus haut atteint)", async () => {
  faux.installerRoles(configRoles);
  const s = serveur();
  const membre = faux.fauxMembre(s, []);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 0, niveau: 7 });
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R0_5"]);
  assert.strictEqual(rolesNiveaux.texteRoleNiveau(rapport), "Niveau 5 (attribué)");
});

test("un rôle que le bot ne peut pas retirer reste porté, et le refus est noté", async () => {
  faux.installerRoles(configRoles);
  const s = serveur(roles.map((r) => (r.id === "R0_2" ? { ...r, editable: false } : r)));
  const membre = faux.fauxMembre(s, ["R0_2"]);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 0, niveau: 0 });
  assert.ok(membre.roles.cache.has("R0_2"));
  assert.strictEqual(rapport.echecs.length, 1);
  assert.ok(rapport.echecs[0].includes("retrait impossible"), rapport.echecs[0]);
});

test("un palier que le bot ne peut pas attribuer n'est pas porté : le rapport le dit, sans repli sur un autre palier", async () => {
  faux.installerRoles(configRoles);
  const s = serveur(roles.map((r) => (r.id === "R0_10" ? { ...r, editable: false } : r)));
  const membre = faux.fauxMembre(s, []);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 0, niveau: 10 });
  assert.deepStrictEqual([...membre.roles.cache.keys()], []);
  assert.strictEqual(rapport.porte, false);
  assert.ok(rapport.echecs.some((e) => e.includes("attribution impossible")), rapport.echecs.join(" | "));
  assert.ok(rolesNiveaux.texteRoleNiveau(rapport).includes("non attribué"));
});

test("un palier qui pointe vers un rôle supprimé du serveur est signalé, avec le nom enregistré", async () => {
  faux.installerRoles({ 0: { 1: ["R_DISPARU", "Ancien grade"] } });
  const s = serveur();
  const membre = faux.fauxMembre(s, []);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(s, membre, SERVEUR, { prestige: 0, niveau: 1 });
  assert.ok(rapport.echecs[0].includes("rôle introuvable"), rapport.echecs[0]);
  assert.strictEqual(rapport.roleVise.nom, "Ancien grade");
  faux.installerRoles(configRoles);
});

test("sans membre (sorti du serveur), rien n'est modifié et le rapport le dit", async () => {
  faux.installerRoles(configRoles);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(serveur(), null, SERVEUR, { prestige: 0, niveau: 5 });
  assert.ok(rapport.echecs[0].includes("membre introuvable"), rapport.echecs[0]);
});

test("si la configuration des rôles ne se lit pas, le rapport le dit au lieu de lever une erreur", async () => {
  faux.ServerRole.findOne = async () => { throw new Error("base indisponible"); };
  const membre = faux.fauxMembre(serveur(), ["R0_2"]);
  const rapport = await rolesNiveaux.synchroniserRolesNiveau(serveur(), membre, SERVEUR, { prestige: 0, niveau: 5 });
  assert.ok(rapport.echecs[0].includes("base indisponible"), rapport.echecs[0]);
  assert.ok(membre.roles.cache.has("R0_2"), "rien n'est retiré sans configuration lue");
  faux.installerRoles(configRoles);
});

test("passage de prestige : l'XP au-delà du seuil est gardée, l'XP totale ne change pas, le rôle de prestige suit", async () => {
  faux.installerRoles(configRoles);
  const base = faux.installerUtilisateurs();
  const seuil = blocPrestige(0);
  const fiche = { userID: MEMBRE, serverID: SERVEUR, prestige: 0, level: 50, xp: seuil + 50, careerXP: seuil + 50, falconix: 0 };
  base.docs.push(fiche);
  const salon = faux.fauxSalonLog();
  const s = serveur(roles, { IMP: salon });
  const membre = faux.fauxMembre(s, ["R0_10"]);

  await levelUp({ guild: s, member: membre, author: membre.user }, { ...fiche }, seuil + 50, { gainAtomique: true });

  assert.strictEqual(fiche.prestige, 1);
  assert.strictEqual(fiche.xp, 50, "l'XP au-delà du seuil reste acquise");
  assert.strictEqual(fiche.level, niveauDepuisXp(50, 1));
  assert.strictEqual(carriereDerivee(fiche), seuil + 50, "l'XP totale est la somme des gains");
  assert.deepStrictEqual([...membre.roles.cache.keys()], ["R1_1"], "le rôle du prestige 0 part, celui du prestige 1 niveau 1 arrive");
  assert.ok(salon.messages.length >= 1, "le passage est annoncé dans le salon d'annonces");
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
