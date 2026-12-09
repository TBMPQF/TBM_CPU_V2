"use strict";
// Tests du délai sans live (Twitch) : le rôle streamer reste pendant le délai du serveur, puis il est retiré
// avec le message de live. Lancement : node tests/test-streamers.js (depuis la racine du dépôt).
// Aucun réseau : chaque requête Twitch échoue tout de suite, la base et Discord sont factices.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");
const JOUR = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-01-01T12:00:00Z");

// Twitch : aucun appel réseau. twitch.js reçoit une erreur et répond « inconnu » (null), sans inventer de statut.
const axios = require("axios");
const horsLigne = async () => { throw new Error("réseau désactivé (test)"); };
axios.get = horsLigne;
axios.post = horsLigne;

// config.json est généré au démarrage du conteneur : on le remplace avant le chargement de twitch.js.
const CONFIG = path.join(RACINE, "config.json");
const resolutionOriginale = Module._resolveFilename;
Module._resolveFilename = function (requete, parent, ...reste) {
  if (requete === "./config.json" && parent?.filename === path.join(RACINE, "twitch.js")) return CONFIG;
  return resolutionOriginale.call(this, requete, parent, ...reste);
};
require.cache[CONFIG] = {
  id: CONFIG, filename: CONFIG, loaded: true, exports: { twitch: { clientId: "test", clientSecret: "test" } },
  children: [], paths: [],
};

// Modèles factices : le passage périodique de twitch.js les lit, ces tests ne le lancent pas.
const faux = { find: async () => [], findOne: async () => null, create: async () => null };
for (const nom of ["TwitchStreamers", "serverConfig"]) {
  const fichier = path.join(RACINE, "models", `${nom}.js`);
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

const { verifierInactivite, handleStreamerOffline } = require(path.join(RACINE, "twitch.js"));
const { doitExpirerRole, delaiInactiviteJours, DELAIS_INACTIVITE, construireSelectDelai } =
  require(path.join(RACINE, "utils", "twitchInactivite.js"));

// Faux Discord : un rôle « Live », un membre (qui l'a ou non), un salon avec son message de live.
function monde({ aLeRole = true, auteurMessage = "bot" } = {}) {
  const journal = [];
  const roles = new Map(aLeRole ? [["r1", { id: "r1", name: "Live" }]] : []);
  const membre = {
    id: "m1",
    roles: {
      cache: roles,
      add: async (role) => { roles.set(role.id, role); journal.push(`ajout:${role.id}`); },
      remove: async (role) => { roles.delete(role.id); journal.push(`retrait:${role.id}`); },
    },
  };
  const messages = new Map([[
    "msg1",
    {
      id: "msg1",
      author: { id: auteurMessage },
      edit: async () => { journal.push("edition:msg1"); },
      delete: async () => { messages.delete("msg1"); journal.push("suppression:msg1"); },
    },
  ]]);
  const salon = {
    messages: {
      fetch: async (id) => {
        const message = messages.get(id);
        if (!message) throw new Error("message introuvable (test)");
        return message;
      },
    },
  };
  const guilde = { roles: { cache: new Map([["r1", { id: "r1", name: "Live" }]]), fetch: async () => null } };
  return { journal, membre, salon, guilde, messages, bot: { user: { id: "bot" } } };
}

// Entrée streamer (document factice avec sa sauvegarde comptée).
function entree({ isLive = false, lastLiveAt = new Date(T0), lastMessageId = "msg1" } = {}) {
  const e = { twitchUsername: "tbm", isLive, lastLiveAt, lastMessageId, saves: 0 };
  e.save = async () => { e.saves++; };
  return e;
}

// Réglage du serveur : sans le champ, le délai par défaut s'applique.
function configAvecDelai(jours) {
  return {
    TwitchRoleID: "r1",
    TwitchRoleName: "Live",
    ...(jours === undefined ? {} : { TwitchDelaiInactiviteJours: jours }),
  };
}

async function passage(m, e, cfg, maintenant, data = { lastMessageId: e.lastMessageId }) {
  await verifierInactivite({
    streamerEntry: e, member: m.membre, bot: m.bot, guild: m.guilde, channel: m.salon, data, serverConfig: cfg, maintenant,
  });
}

let echecs = 0;
async function test(nom, fn) {
  try {
    await fn();
    console.log(`✔ ${nom}`);
  } catch (erreur) {
    echecs++;
    console.log(`✘ ${nom}\n    ${erreur.message}`);
  }
}

(async () => {
  // Règle du délai (fonction pure)
  await test("pas de retrait tant que le délai n'est pas écoulé", () => {
    assert.strictEqual(doitExpirerRole({ enLive: false, dernierLive: T0, maintenant: T0 + 7 * JOUR - 1, jours: 7 }), false);
  });
  await test("retrait dès que le délai est écoulé", () => {
    assert.strictEqual(doitExpirerRole({ enLive: false, dernierLive: T0, maintenant: T0 + 7 * JOUR, jours: 7 }), true);
  });
  await test("jamais pendant un live, jamais si le délai est désactivé, jamais sans date connue", () => {
    assert.strictEqual(doitExpirerRole({ enLive: true, dernierLive: T0, maintenant: T0 + 99 * JOUR, jours: 7 }), false);
    assert.strictEqual(doitExpirerRole({ enLive: false, dernierLive: T0, maintenant: T0 + 99 * JOUR, jours: 0 }), false);
    assert.strictEqual(doitExpirerRole({ enLive: false, dernierLive: null, maintenant: T0 + 99 * JOUR, jours: 7 }), false);
  });

  // Réglage par serveur
  await test("sans réglage enregistré, le délai est de 7 jours", () => {
    assert.strictEqual(delaiInactiviteJours({}), 7);
    assert.strictEqual(delaiInactiviteJours({ TwitchDelaiInactiviteJours: null }), 7);
  });
  await test("le réglage du serveur est lu tel quel (0 = jamais)", () => {
    assert.strictEqual(delaiInactiviteJours({ TwitchDelaiInactiviteJours: 0 }), 0);
    assert.strictEqual(delaiInactiviteJours({ TwitchDelaiInactiviteJours: 14 }), 14);
  });
  await test("le menu de /setconfig coche le délai actuel, et lui seul", () => {
    const menu = construireSelectDelai({ TwitchDelaiInactiviteJours: 14 }).toJSON().components[0];
    assert.deepStrictEqual(menu.options.filter((o) => o.default).map((o) => o.value), ["14"]);
    assert.deepStrictEqual(DELAIS_INACTIVITE.map((d) => d.jours), [0, 1, 3, 7, 14, 30]);
  });

  // Passages successifs
  await test("pendant le délai : le rôle et le message de live restent", async () => {
    const m = monde();
    const e = entree();
    await passage(m, e, configAvecDelai(7), T0 + 3 * JOUR);
    assert.ok(m.membre.roles.cache.has("r1"), "le rôle doit rester");
    assert.ok(m.messages.has("msg1"), "le message de live doit rester");
    assert.deepStrictEqual(m.journal, []);
  });
  await test("au bout du délai : rôle retiré, message supprimé, base mise à jour", async () => {
    const m = monde();
    const e = entree();
    await passage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.ok(!m.membre.roles.cache.has("r1"));
    assert.ok(!m.messages.has("msg1"));
    assert.strictEqual(e.lastMessageId, null);
    assert.ok(e.saves >= 1, "la base doit être enregistrée");
    assert.deepStrictEqual(m.journal, ["retrait:r1", "suppression:msg1"]);
  });
  await test("un second passage après l'expiration ne refait rien", async () => {
    const m = monde();
    const e = entree();
    await passage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    const avant = m.journal.length;
    const sauvegardes = e.saves;
    await passage(m, e, configAvecDelai(7), T0 + 8 * JOUR);
    assert.strictEqual(m.journal.length, avant);
    assert.strictEqual(e.saves, sauvegardes);
  });
  await test("délai « Jamais » : rien ne se retire, même après plus d'un an", async () => {
    const m = monde();
    const e = entree();
    await passage(m, e, configAvecDelai(0), T0 + 400 * JOUR);
    assert.deepStrictEqual(m.journal, []);
    assert.ok(m.membre.roles.cache.has("r1"));
  });
  await test("sans réglage enregistré : retrait au bout de 7 jours, pas avant", async () => {
    const m = monde();
    const e = entree();
    await passage(m, e, configAvecDelai(undefined), T0 + 6 * JOUR);
    assert.deepStrictEqual(m.journal, []);
    await passage(m, e, configAvecDelai(undefined), T0 + 7 * JOUR);
    assert.ok(!m.membre.roles.cache.has("r1"));
  });
  await test("streamer en live : rien ne se retire, même avec une date ancienne", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: new Date(T0 - 100 * JOUR) });
    await passage(m, e, configAvecDelai(7), T0);
    assert.deepStrictEqual(m.journal, []);
  });
  await test("données d'avant cette version (sans date) : le délai démarre au premier passage", async () => {
    const m = monde();
    const e = entree({ lastLiveAt: null });
    await passage(m, e, configAvecDelai(7), T0);
    assert.deepStrictEqual(m.journal, []);
    assert.strictEqual(e.lastLiveAt.getTime(), T0);
    await passage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.ok(!m.membre.roles.cache.has("r1"));
  });
  await test("un message écrit par quelqu'un d'autre n'est jamais supprimé", async () => {
    const m = monde({ auteurMessage: "humain" });
    const e = entree();
    await passage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.ok(m.messages.has("msg1"));
    assert.strictEqual(e.lastMessageId, null);
  });
  await test("membre absent du serveur : le message part quand même, sans erreur", async () => {
    const m = monde();
    const e = entree();
    await verifierInactivite({
      streamerEntry: e, member: null, bot: m.bot, guild: m.guilde, channel: m.salon,
      data: { lastMessageId: "msg1" }, serverConfig: configAvecDelai(7), maintenant: T0 + 7 * JOUR,
    });
    assert.ok(!m.messages.has("msg1"));
  });

  // Fin de live
  await test("fin de live : le rôle reste et le délai part de la fin du live", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: null });
    const donnees = { isLive: true, lastMessageId: "msg1", currentTitle: "Test", peakViewersCount: 3, startedAt: new Date(T0) };
    await handleStreamerOffline(e, m.salon, donnees, m.bot);
    assert.ok(m.membre.roles.cache.has("r1"), "le rôle ne doit pas être retiré à la fin du live");
    assert.deepStrictEqual(m.journal.filter((action) => action.startsWith("retrait")), []);
    assert.strictEqual(e.isLive, false);
    assert.ok(Math.abs(Date.now() - e.lastLiveAt.getTime()) < 60 * 1000, "lastLiveAt doit être la fin du live");
  });

  if (echecs > 0) {
    console.log(`\n${echecs} test(s) en échec`);
    process.exit(1);
  }
  console.log("\nTous les tests du délai sans live passent.");
})();
