"use strict";
// Tests de la fin des mutes : le passage libère les membres dont la date est passée et efface leur casier (sans toucher à
// un casier sanctionné entre-temps), et une sanction ne pose plus de minuteur en mémoire.
// Lancement : node tests/test-mutes.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du casier et du serveur sont remplacées par des faux.
const assert = require("assert");
const fs = require("fs");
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

const Warning = require(path.join(RACINE, "models", "warns.js"));
const User = require(path.join(RACINE, "models", "experience.js"));
const mutes = require(path.join(RACINE, "utils", "mutes.js"));
const automod = require(path.join(RACINE, "automod.js"));

const ID_SERVEUR = "100000000000000001";
const ID_MEMBRE = "100000000000000002";
const MAINTENANT = Date.UTC(2026, 11, 12, 12, 0, 0);

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Comme les caches de discord.js (des Collection) : une Map qui sait aussi chercher (find) et tester (some).
class Collection extends Map {
  find(fonction) {
    for (const valeur of this.values()) if (fonction(valeur)) return valeur;
    return undefined;
  }
  some(fonction) {
    for (const valeur of this.values()) if (fonction(valeur)) return true;
    return false;
  }
}

// Remplace les méthodes données par des faux qui notent leurs appels, puis rétablit les originales.
async function avecFaux(remplacements, fonction) {
  const restaurations = [];
  const appels = {};
  for (const [cle, objet, methode, implementation] of remplacements) {
    const possedeDirectement = Object.prototype.hasOwnProperty.call(objet, methode);
    const original = objet[methode];
    appels[cle] = [];
    objet[methode] = (...args) => { appels[cle].push(args); return implementation(...args); };
    restaurations.push(() => { if (possedeDirectement) objet[methode] = original; else delete objet[methode]; });
  }
  try {
    return await fonction(appels);
  } finally {
    restaurations.reverse().forEach((restaurer) => restaurer());
  }
}

// Un membre avec ses rôles. Retirer un rôle le retire de son cache, comme sur Discord.
function faitMembre(id, roles = []) {
  const cache = new Collection(roles.map((r) => [r.id, r]));
  const membre = {
    id,
    roles: {
      cache,
      remove: async (role) => { cache.delete(role.id); membre.retires = [...(membre.retires ?? []), role.id]; },
    },
  };
  return membre;
}

function faitServeur(membres, roles) {
  const membresCache = new Collection(membres.map((m) => [m.id, m]));
  return {
    id: ID_SERVEUR,
    roles: { cache: new Collection(roles.map((r) => [r.id, r])), create: async () => null },
    channels: { cache: new Collection() },
    members: {
      fetch: async (id) => {
        const membre = membresCache.get(id);
        if (!membre) throw new Error("Unknown Member");
        return membre;
      },
      cache: membresCache,
    },
  };
}

// Le faux de Warning.find : la chaîne find(...).limit(n).lean() rend les casiers donnés.
function fauxRecherche(casiers) {
  return () => ({ limit: () => ({ lean: async () => casiers }) });
}

test("fin d'un mute : le rôle est retiré, le rôle supprimé s'il ne sert plus, et le casier effacé", async () => {
  let roleSupprime = false;
  const role = { id: "r1", name: mutes.NOM_ROLE_MUTED, delete: async () => { roleSupprime = true; } };
  const membre = faitMembre(ID_MEMBRE, [role]);
  const guilde = faitServeur([membre], [role]);
  const bot = { guilds: { cache: new Collection([[ID_SERVEUR, guilde]]) } };
  const casier = { _id: "c1", userId: ID_MEMBRE, guildId: ID_SERVEUR, muteEnd: new Date(MAINTENANT - 1000) };

  await avecFaux([
    ["casier.find", Warning, "find", fauxRecherche([casier])],
    ["casier.deleteOne", Warning, "deleteOne", async () => ({})],
  ], async (appels) => {
    const libres = await mutes.libererMutesEchus(bot, MAINTENANT);
    assert.strictEqual(libres, 1);
    assert.deepStrictEqual(appels["casier.find"], [[{ muteEnd: { $lte: new Date(MAINTENANT) } }]]);
    assert.deepStrictEqual(membre.retires, ["r1"], "le rôle doit être retiré du membre");
    assert.strictEqual(roleSupprime, true, "le rôle ne sert plus : il doit être supprimé");
    assert.deepStrictEqual(appels["casier.deleteOne"], [[{ _id: "c1", muteEnd: casier.muteEnd }]]);
  });
});

test("un casier sanctionné à nouveau entre-temps n'est pas effacé : la suppression porte sur la date de fin lue", async () => {
  const bot = { guilds: { cache: new Collection() } };
  const casier = { _id: "c2", userId: ID_MEMBRE, guildId: ID_SERVEUR, muteEnd: new Date(MAINTENANT - 5000) };
  await avecFaux([
    ["casier.find", Warning, "find", fauxRecherche([casier])],
    ["casier.deleteOne", Warning, "deleteOne", async () => ({})],
  ], async (appels) => {
    await mutes.libererMutesEchus(bot, MAINTENANT);
    const filtre = appels["casier.deleteOne"][0][0];
    assert.strictEqual(filtre._id, "c2");
    assert.strictEqual(filtre.muteEnd.getTime(), casier.muteEnd.getTime(), "la date de fin doit faire partie du filtre");
  });
});

test("passage sans mute échu : rien n'est retiré ni effacé", async () => {
  const bot = { guilds: { cache: new Collection() } };
  await avecFaux([
    ["casier.find", Warning, "find", fauxRecherche([])],
    ["casier.deleteOne", Warning, "deleteOne", async () => ({})],
  ], async (appels) => {
    assert.strictEqual(await mutes.libererMutesEchus(bot, MAINTENANT), 0);
    assert.deepStrictEqual(appels["casier.deleteOne"], []);
  });
});

test("une sanction ne pose plus de minuteur en mémoire : la fin du mute est portée par la base", async () => {
  const role = { id: "r3", name: mutes.NOM_ROLE_MUTED, delete: async () => {} };
  const membre = faitMembre(ID_MEMBRE, []);
  membre.roles.add = async () => {};
  const guilde = faitServeur([membre], [role]);
  const casier = { warnings: 3, muteEnd: null, save: async () => {} };

  const minuteurOriginal = global.setTimeout;
  let minuteurs = 0;
  global.setTimeout = (...args) => { minuteurs += 1; return minuteurOriginal(...args); };
  try {
    await avecFaux([
      ["utilisateur.findOneAndUpdate", User, "findOneAndUpdate", async () => null],
    ], async () => {
      await automod.muteMember(Object.assign(membre, { guild: guilde }), casier);
    });
  } finally {
    global.setTimeout = minuteurOriginal;
  }
  assert.ok(casier.muteEnd instanceof Date, "la date de fin doit être enregistrée au casier");
  assert.strictEqual(minuteurs, 0, "aucun minuteur ne doit être posé");
});

test("l'échéancier appelle la fin des mutes à chaque passage", () => {
  const source = fs.readFileSync(path.join(RACINE, "utils", "echeances.js"), "utf8");
  assert.ok(/await libererMutesEchus\(bot, Date\.now\(\)\)/.test(source), "libererMutesEchus n'est pas appelé dans le passage");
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
