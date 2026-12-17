"use strict";
// Tests des correctifs : XP écrite de façon atomique (messages, vocal), santé du bot, renommage des salons.
// Lancement : node tests/test-correctifs.js (depuis la racine du dépôt). Aucune base réelle ni réseau :
// un faux modèle « Levels » en mémoire reproduit les opérations utilisées, et les dépendances lourdes
// sont remplacées avant le chargement des modules.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");

// Remplace un module du projet par un faux, avant qu'un autre module ne le charge.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// Valeurs par défaut du schéma, posées à la création d'un membre (comme Mongoose le fait).
const DEFAUTS = { xp: 0, careerXP: 0, level: 0, messageCount: 0, voiceTime: 0, prestige: 0 };

// Faux modèle « Levels » : findOne, updateOne et findOneAndUpdate (upsert, new, $inc, $set, $setOnInsert).
// Chaque opération s'exécute d'un bloc, comme MongoDB le fait pour un document.
function creerModeleFactice() {
  const docs = [];
  const journal = [];

  const correspond = (doc, filtre) =>
    Object.entries(filtre).every(([champ, condition]) => {
      const valeur = doc[champ];
      if (condition !== null && typeof condition === "object") {
        return Object.entries(condition).every(([op, cible]) => {
          if (op === "$lt") return valeur < cible;
          if (op === "$lte") return valeur <= cible;
          if (op === "$gte") return valeur >= cible;
          if (op === "$gt") return valeur > cible;
          throw new Error(`Opérateur non géré par le faux modèle : ${op}`);
        });
      }
      return valeur === condition;
    });

  function appliquer(doc, maj, creation) {
    for (const [champ, v] of Object.entries(maj.$inc || {})) doc[champ] = (Number(doc[champ]) || 0) + v;
    for (const [champ, v] of Object.entries(maj.$set || {})) doc[champ] = v;
    if (creation) for (const [champ, v] of Object.entries(maj.$setOnInsert || {})) doc[champ] = v;
  }

  return {
    docs,
    journal,
    async findOne(filtre) {
      const doc = docs.find((d) => correspond(d, filtre));
      return doc ? { ...doc } : null;
    },
    async updateOne(filtre, maj) {
      journal.push({ op: "updateOne", maj });
      const doc = docs.find((d) => correspond(d, filtre));
      if (!doc) return { modifiedCount: 0 };
      appliquer(doc, maj, false);
      return { modifiedCount: 1 };
    },
    async findOneAndUpdate(filtre, maj, options = {}) {
      journal.push({ op: "findOneAndUpdate", maj });
      const doc = docs.find((d) => correspond(d, filtre));
      if (!doc) {
        if (!options.upsert) return null;
        const cree = { ...DEFAUTS, userID: filtre.userID, serverID: filtre.serverID };
        docs.push(cree);
        appliquer(cree, maj, true);
        return options.returnDocument === 'after' ? { ...cree } : null;
      }
      const avant = { ...doc };
      appliquer(doc, maj, false);
      return options.returnDocument === 'after' ? { ...doc } : avant;
    },
  };
}

const modele = creerModeleFactice();
remplacer("models/experience.js", modele);
remplacer("models/serverRole.js", { findOne: async () => null });
remplacer("utils/configServeur.js", { configServeur: async () => ({ implicationsChannelID: null, suggestionsChannelID: null }) });
remplacer("automod.js", { filterMessage: async () => false });
remplacer("models/suggestion.js", {});
remplacer("models/messageRandom.js", { bump: [] });
remplacer("models/serverConfig.js", { findOne: async () => null });
remplacer("utils/boost.js", { estMessageBoost: () => false, repondreBoost: () => {} });
remplacer("utils/detecteurs.js", { mentionsGlobalesDeclenchees: () => false });
remplacer("utils/moderation.js", { muterSpamMentions: async () => {} });
remplacer("utils/commandesPersonnalisees.js", { traiterCommandePersonnalisee: async () => false });

const { calculerGain, ajouterXp, ajouterTempsVocal, enregistrerMessage } = require(path.join(RACINE, "utils", "experience.js"));
const levelUp = require(path.join(RACINE, "models", "levelUp.js"));
const { updateUserVoiceTime } = require(path.join(RACINE, "models", "shared.js"));
const messageCreate = require(path.join(RACINE, "Events", "messageCreate.js"));
const { reponseSante } = require(path.join(RACINE, "utils", "sante.js"));
const { renommerSiChange } = require(path.join(RACINE, "utils", "renommage.js"));

const T0 = Date.parse("2026-12-09T12:00:00Z");
const a = (secondes) => new Date(T0 + secondes * 1000);
const reinitialiser = () => {
  modele.docs.length = 0;
  modele.journal.length = 0;
};
const doc = (userID) => modele.docs.find((d) => d.userID === userID);

// Contexte minimal pour levelUp : un membre sans rôle à appliquer.
const contexte = {
  guild: { id: "G", channels: { cache: new Map() }, roles: { cache: new Map() } },
  member: { roles: { cache: new Map(), add: async () => {}, remove: async () => {} }, fetch: async () => {} },
  author: { id: "L", username: "lia" },
};

let echecs = 0;
async function test(nom, fonction) {
  try {
    await fonction();
    console.log(`  ✔ ${nom}`);
  } catch (erreur) {
    echecs++;
    console.error(`  ✘ ${nom}\n    ${erreur.message}`);
  }
}

(async () => {
  console.log("XP des messages et du vocal (utils/experience.js)");

  await test("boost actif : le gain est multiplié par le multiplicateur du boost", () => {
    assert.strictEqual(calculerGain({ tirage: 10, multiplicateur: 1, boostJusqua: a(3600), boostMultiplicateur: 3, maintenant: a(0) }), 30);
  });
  await test("boost sans multiplicateur enregistré : ×2", () => {
    assert.strictEqual(calculerGain({ tirage: 10, multiplicateur: 1, boostJusqua: a(3600), boostMultiplicateur: undefined, maintenant: a(0) }), 20);
  });
  await test("boost expiré : aucune multiplication", () => {
    assert.strictEqual(calculerGain({ tirage: 10, multiplicateur: 1, boostJusqua: a(-60), boostMultiplicateur: 3, maintenant: a(0) }), 10);
  });

  const message = (extra = {}) => ({ userID: "A", serverID: "G", username: "alice", serverName: "Serveur", multiplicateur: 1.1, tirage: 20, ...extra });

  await test("premier message : le membre est créé avec son XP de départ", async () => {
    reinitialiser();
    const resultat = await enregistrerMessage(modele, message({ maintenant: a(0) }));
    assert.strictEqual(resultat.gain, 22);
    assert.strictEqual(doc("A").xp, 22);
    assert.strictEqual(doc("A").careerXP, 22);
    assert.strictEqual(doc("A").messageCount, 1);
    assert.strictEqual(doc("A").username, "alice");
    assert.strictEqual(doc("A").serverName, "Serveur");
  });
  await test("délai de 10 s : un message rapproché compte mais ne donne pas d'XP", async () => {
    const resultat = await enregistrerMessage(modele, message({ maintenant: a(3) }));
    assert.strictEqual(resultat.gain, 0);
    assert.strictEqual(resultat.utilisateur, null);
    assert.strictEqual(doc("A").messageCount, 2);
    assert.strictEqual(doc("A").xp, 22);
  });
  await test("la fenêtre de 10 s repart à chaque message, comme avant", async () => {
    // 9 s après le message précédent (mais 12 s après le premier) : toujours pas d'XP
    const resultat = await enregistrerMessage(modele, message({ maintenant: a(12) }));
    assert.strictEqual(resultat.gain, 0);
    assert.strictEqual(doc("A").lastMessageDate.getTime(), a(12).getTime());
  });
  await test("après le délai : l'XP s'ajoute à l'XP et à l'XP de carrière", async () => {
    const resultat = await enregistrerMessage(modele, message({ maintenant: a(23), multiplicateur: 1, tirage: 20 }));
    assert.strictEqual(resultat.gain, 20);
    assert.strictEqual(doc("A").xp, 42);
    assert.strictEqual(doc("A").careerXP, 42);
  });
  await test("boost acheté : pris en compte au moment du gain", async () => {
    doc("A").boostXpJusqua = a(3600);
    doc("A").boostXpMultiplicateur = 3;
    const resultat = await enregistrerMessage(modele, message({ maintenant: a(40), multiplicateur: 1, tirage: 10 }));
    assert.strictEqual(resultat.gain, 30);
    assert.strictEqual(doc("A").xp, 72);
  });
  await test("vingt messages simultanés : une seule XP accordée, les vingt comptés", async () => {
    reinitialiser();
    const resultats = await Promise.all(
      Array.from({ length: 20 }, () => enregistrerMessage(modele, message({ userID: "V", maintenant: a(0), multiplicateur: 1, tirage: 10 })))
    );
    assert.strictEqual(resultats.filter((r) => r.gain > 0).length, 1);
    assert.strictEqual(doc("V").messageCount, 20);
    assert.strictEqual(doc("V").xp, 10);
  });
  await test("temps vocal : ajouté au compteur d'un membre existant, sans en créer", async () => {
    reinitialiser();
    modele.docs.push({ ...DEFAUTS, userID: "V1", serverID: "G" });
    await ajouterTempsVocal(modele, { userID: "V1", serverID: "G", secondes: 60 });
    await ajouterTempsVocal(modele, { userID: "Z", serverID: "G", secondes: 60 });
    assert.strictEqual(doc("V1").voiceTime, 60);
    assert.strictEqual(modele.docs.length, 1);
  });
  await test("XP ajoutée à un membre absent : aucun document renvoyé", async () => {
    reinitialiser();
    assert.strictEqual(await ajouterXp(modele, { userID: "Z", serverID: "G", xp: 5 }), null);
  });

  console.log("Niveau (models/levelUp.js)");

  await test("XP atomique : le niveau suit, l'XP n'est pas réécrite", async () => {
    reinitialiser();
    modele.docs.push({ ...DEFAUTS, userID: "L", serverID: "G", xp: 95, careerXP: 95 });
    const maj = await ajouterXp(modele, { userID: "L", serverID: "G", xp: 20 });
    modele.journal.length = 0; // on ne garde que les écritures de levelUp
    await levelUp(contexte, maj, maj.xp, { gainAtomique: true });
    assert.strictEqual(doc("L").level, 1);
    assert.strictEqual(doc("L").xp, 115);
    assert.ok(
      modele.journal.every((e) => !(e.maj.$set && "xp" in e.maj.$set)),
      "levelUp a réécrit l'XP en mode atomique"
    );
  });
  await test("concurrence : un gain déjà écrit n'entraîne ni descente de niveau ni recul de l'XP", async () => {
    reinitialiser();
    modele.docs.push({ ...DEFAUTS, userID: "C", serverID: "G", xp: 905, level: 3 });
    await levelUp(contexte, { userID: "C", serverID: "G", xp: 899 }, 899, { gainAtomique: true });
    assert.strictEqual(doc("C").level, 3);
    assert.strictEqual(doc("C").xp, 905);
  });
  await test("sans l'option : comportement d'origine conservé (descente et réécriture de l'XP)", async () => {
    reinitialiser();
    modele.docs.push({ ...DEFAUTS, userID: "C", serverID: "G", xp: 905, level: 3 });
    await levelUp(contexte, { userID: "C", serverID: "G", xp: 899 }, 899);
    assert.strictEqual(doc("C").level, 2);
    assert.strictEqual(doc("C").xp, 899);
  });

  console.log("Messages (Events/messageCreate.js)");

  const bot = {};
  const serveur = { id: "G", name: "Serveur de test", members: { cache: new Map() }, channels: { cache: new Map() } };
  const messageDe = (auteurId) => ({
    author: { id: auteurId, username: `user${auteurId}`, bot: false },
    guild: serveur,
    member: null,
    embeds: [],
    content: "bonjour",
    mentions: { everyone: false },
    channel: { id: "C1" },
    delete: async () => {},
  });

  await test("premier message, membre absent du cache : XP accordée sans erreur", async () => {
    reinitialiser();
    await messageCreate.execute(messageDe("M1"), bot);
    assert.ok(doc("M1").xp >= 1, "aucune XP accordée");
    assert.strictEqual(doc("M1").messageCount, 1);
  });
  await test("deuxième message dans les 10 s : compté, sans XP", async () => {
    const avant = doc("M1").xp;
    await messageCreate.execute(messageDe("M1"), bot);
    assert.strictEqual(doc("M1").xp, avant);
    assert.strictEqual(doc("M1").messageCount, 2);
  });
  await test("message après le délai : XP ajoutée", async () => {
    const avant = doc("M1").xp;
    doc("M1").lastMessageDate = new Date(Date.now() - 60 * 1000);
    await messageCreate.execute(messageDe("M1"), bot);
    assert.ok(doc("M1").xp > avant, "aucune XP après le délai");
    assert.strictEqual(doc("M1").messageCount, 3);
  });

  console.log("Vocal (models/shared.js)");

  await test("temps vocal : ajouté au compteur du membre", async () => {
    reinitialiser();
    modele.docs.push({ ...DEFAUTS, userID: "V1", serverID: "G", voiceTime: 100 });
    await updateUserVoiceTime("V1", "G", 60);
    assert.strictEqual(doc("V1").voiceTime, 160);
  });

  console.log("Santé (utils/sante.js)");

  await test("bot connecté : 200", () => {
    assert.strictEqual(reponseSante({ isReady: () => true }).code, 200);
  });
  await test("bot déconnecté : 503", () => {
    assert.strictEqual(reponseSante({ isReady: () => false }).code, 503);
  });

  console.log("Renommage des salons (utils/renommage.js)");

  await test("nom identique : aucun appel à Discord", async () => {
    let appels = 0;
    const salon = { name: "丨MINECRAFT丨 3 / 20", setName: async () => { appels++; } };
    assert.strictEqual(await renommerSiChange(salon, "丨MINECRAFT丨 3 / 20"), false);
    assert.strictEqual(appels, 0);
  });
  await test("nom différent : renommé une seule fois", async () => {
    const salon = { name: "丨MINECRAFT丨 3 / 20", setName: async (nom) => { salon.name = nom; } };
    assert.strictEqual(await renommerSiChange(salon, "丨MINECRAFT丨 4 / 20"), true);
    assert.strictEqual(salon.name, "丨MINECRAFT丨 4 / 20");
  });
  await test("renommage en cours : les appels suivants sont ignorés", async () => {
    let appels = 0;
    let liberer;
    const attente = new Promise((resolve) => { liberer = resolve; });
    const salon = { name: "A", setName: async (nom) => { appels++; await attente; salon.name = nom; } };
    const premier = renommerSiChange(salon, "B");
    const second = await renommerSiChange(salon, "C");
    liberer();
    assert.strictEqual(await premier, true);
    assert.strictEqual(second, false);
    assert.strictEqual(appels, 1);
    assert.strictEqual(salon.name, "B");
  });
  await test("erreur pendant le renommage : le verrou est libéré", async () => {
    let echoue = true;
    const salon = { name: "A", setName: async (nom) => { if (echoue) throw new Error("429"); salon.name = nom; } };
    await assert.rejects(renommerSiChange(salon, "B"), /429/);
    echoue = false;
    assert.strictEqual(await renommerSiChange(salon, "B"), true);
  });

  if (echecs > 0) {
    console.error(`\n${echecs} test(s) en échec.`);
    process.exit(1);
  }
  console.log("\nTous les tests des correctifs sont passés.");
})();
