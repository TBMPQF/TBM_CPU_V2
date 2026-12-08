"use strict";
// Tests du rapport d'erreurs du fil ERROR : un seul message du bot, modifié à chaque passage.
// Lancement : node tests/test-rapport.js (depuis la racine du dépôt). Le fil Discord est simulé : aucun appel réseau.
const assert = require("assert");
const path = require("path");
const { Collection } = require("discord.js");
const { nettoyerRapportsErreurs, publierRapportErreurs } = require(path.join(__dirname, "..", "utils", "filErreurs.js"));

const BOT_ID = "900000000000000010";
const MEMBRE_ID = "900000000000000011";
const HEURE_MS = 60 * 60 * 1000;
const JOUR_MS = 24 * HEURE_MS;
const MAINTENANT = Date.parse("2026-12-08T12:00:00Z");

let compteur = 0;
const nouvelId = () => String(++compteur).padStart(8, "0"); // comme Discord : plus récent = identifiant plus grand

// Un fil ERROR simulé. Chaque envoi, modification et suppression est noté dans « appels ».
function creerFil() {
  const messages = new Map();
  const fil = {
    name: "ERROR",
    archived: false,
    appels: [],
    messages: {
      fetch: async (options = {}) => {
        const plusRecents = [...messages.values()].reverse(); // Discord renvoie le plus récent en premier
        const debut = options.before ? plusRecents.findIndex((m) => m.id === options.before) + 1 : 0;
        return new Collection(plusRecents.slice(debut, debut + (options.limit ?? 50)).map((m) => [m.id, m]));
      },
    },
    send: async (contenu) => {
      fil.appels.push("send");
      return creer(BOT_ID, contenu.embeds, 0);
    },
    bulkDelete: async (liste) => {
      fil.appels.push("bulkDelete");
      for (const message of liste) messages.delete(message.id);
    },
    setArchived: async (archive) => {
      fil.appels.push("setArchived");
      fil.archived = archive;
    },
    lesMessages: () => [...messages.values()],
    // Prépare le fil avant le passage : un message vieux de « ageMs ».
    creerMessage: (auteurId, embeds, ageMs) => creer(auteurId, embeds, ageMs),
  };

  function creer(auteurId, embeds, ageMs) {
    const message = {
      id: nouvelId(),
      author: { id: auteurId },
      embeds,
      createdTimestamp: MAINTENANT - ageMs,
      edit: async (contenu) => {
        if (!messages.has(message.id)) throw new Error("Unknown Message");
        fil.appels.push("edit");
        message.embeds = contenu.embeds;
        return message;
      },
      delete: async () => {
        fil.appels.push("delete");
        messages.delete(message.id);
      },
    };
    messages.set(message.id, message);
    return message;
  }

  return fil;
}

// Le salon Log : le fil ERROR est soit actif, soit archivé.
function creerSalonLog(fil, { archive = false } = {}) {
  const threads = new Collection([["1", fil]]);
  return {
    threads: {
      fetchActive: async () => ({ threads: archive ? new Collection() : threads }),
      fetchArchived: async () => ({ threads: archive ? threads : new Collection() }),
      create: async () => fil,
    },
  };
}

const descriptionDe = (message) => message.embeds[0]?.data?.description ?? "";

const tests = [];
const test = (nom, fn) => tests.push({ nom, fn });

test("premier passage : un seul message du bot, le rapport est envoyé", async () => {
  const fil = creerFil();
  await publierRapportErreurs(creerSalonLog(fil), [], BOT_ID, MAINTENANT);
  assert.equal(fil.lesMessages().length, 1);
  assert.deepEqual(fil.appels, ["send"]);
});

test("passages suivants : le rapport est modifié, il n'en est pas reposté un nouveau", async () => {
  const fil = creerFil();
  const salon = creerSalonLog(fil);
  await publierRapportErreurs(salon, [], BOT_ID, MAINTENANT);
  const premier = fil.lesMessages()[0];
  await publierRapportErreurs(salon, [{ date: MAINTENANT, texte: "TypeError: test de rapport" }], BOT_ID, MAINTENANT + 5 * HEURE_MS);

  assert.equal(fil.lesMessages().length, 1, "un seul rapport dans le fil");
  assert.equal(fil.lesMessages()[0].id, premier.id, "c'est le même message, modifié");
  assert.deepEqual(fil.appels, ["send", "edit"]);
  assert.match(descriptionDe(premier), /test de rapport/);
});

test("anciens rapports : supprimés, messages des membres gardés", async () => {
  const fil = creerFil();
  const ancien = fil.creerMessage(BOT_ID, [], 20 * JOUR_MS); // plus de 14 jours : supprimé un par un
  const troisJours = fil.creerMessage(BOT_ID, [], 3 * JOUR_MS);
  const deuxJours = fil.creerMessage(BOT_ID, [], 2 * JOUR_MS);
  const recent = fil.creerMessage(BOT_ID, [], 5 * HEURE_MS); // le plus récent : c'est lui qui est modifié
  const membre = fil.creerMessage(MEMBRE_ID, [], JOUR_MS);

  await publierRapportErreurs(creerSalonLog(fil), [], BOT_ID, MAINTENANT);

  const restants = fil.lesMessages();
  const restantsDuBot = restants.filter((m) => m.author.id === BOT_ID);
  assert.equal(restantsDuBot.length, 1, `un seul rapport du bot, il en reste ${restantsDuBot.length}`);
  assert.equal(restantsDuBot[0].id, recent.id, "le plus récent est celui qui a été modifié");
  assert.ok(restants.includes(membre), "les messages des membres ne sont jamais supprimés");
  assert.ok(!restants.includes(ancien) && !restants.includes(troisJours) && !restants.includes(deuxJours));
  assert.ok(fil.appels.includes("bulkDelete"), "les messages de moins de 14 jours sont supprimés en groupe");
});

test("fil archivé : il est rouvert avant d'être modifié", async () => {
  const fil = creerFil();
  fil.creerMessage(BOT_ID, [], HEURE_MS);
  fil.archived = true;

  await publierRapportErreurs(creerSalonLog(fil, { archive: true }), [], BOT_ID, MAINTENANT);

  assert.equal(fil.archived, false);
  assert.ok(fil.appels.indexOf("setArchived") < fil.appels.indexOf("edit"), `ordre des appels : ${fil.appels.join(", ")}`);
  assert.equal(fil.lesMessages().length, 1);
});

test("rapport supprimé à la main : un nouveau est posté, sans doublon", async () => {
  const fil = creerFil();
  const ancien = fil.creerMessage(BOT_ID, [], HEURE_MS);
  ancien.edit = async () => {
    throw new Error("Unknown Message"); // la modification échoue : le message n'existe plus
  };

  await publierRapportErreurs(creerSalonLog(fil), [], BOT_ID, MAINTENANT);

  const restants = fil.lesMessages();
  assert.equal(restants.length, 1);
  assert.notEqual(restants[0].id, ancien.id, "le nouveau rapport remplace l'ancien");
});

test("démarrage : le fil ne garde que le dernier rapport, sans en poster de nouveau", async () => {
  const fil = creerFil();
  fil.creerMessage(BOT_ID, [], 3 * JOUR_MS);
  fil.creerMessage(BOT_ID, [], 2 * JOUR_MS);
  const recent = fil.creerMessage(BOT_ID, [], HEURE_MS);
  const membre = fil.creerMessage(MEMBRE_ID, [], HEURE_MS);

  await nettoyerRapportsErreurs(creerSalonLog(fil), BOT_ID, MAINTENANT);

  const restants = fil.lesMessages();
  assert.equal(restants.filter((m) => m.author.id === BOT_ID).length, 1);
  assert.ok(restants.includes(recent), "c'est le plus récent qui reste");
  assert.ok(restants.includes(membre), "les messages des membres sont gardés");
  assert.ok(!fil.appels.includes("send") && !fil.appels.includes("edit"), "rien n'est posté ni modifié");
});

(async () => {
  let reussis = 0;
  for (const { nom, fn } of tests) {
    try {
      await fn();
      reussis++;
      console.log(`  ok  ${nom}`);
    } catch (erreur) {
      console.log(`  KO  ${nom}\n      ${String(erreur.stack || erreur).split("\n").slice(0, 4).join("\n      ")}`);
    }
  }
  console.log(`\n${reussis}/${tests.length} tests réussis`);
  process.exit(reussis === tests.length ? 0 : 1);
})();
