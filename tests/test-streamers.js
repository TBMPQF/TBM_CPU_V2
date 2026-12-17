"use strict";
// Tests du rôle streamer et du message de live (Twitch), deux règles distinctes :
// - le rôle streamer part dès que le streamer n'est plus en live, à chaque passage hors ligne ;
// - le message « Live terminé » reste dans le salon jusqu'au délai du serveur, puis il est supprimé.
// Lancement : node tests/test-streamers.js (depuis la racine du dépôt).
// Aucun réseau : les réponses Twitch sont fabriquées, la base et Discord sont factices.
// Démarrage : un live déjà en cours est noté sans annonce, jusqu'au premier passage où Twitch a répondu pour tous les streamers.
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");
const JOUR = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-01-01T12:00:00Z");

// Réponses Twitch fabriquées, par point d'accès (streams, users, games). Sans réponse prévue, un point d'accès
// répond une liste vide, c'est-à-dire « hors ligne ». Un statut 500 simule une API en panne.
let reponsesTwitch = {};
function reponseFactice(status, corps) {
  return { ok: status >= 200 && status < 300, status, json: async () => corps };
}
globalThis.fetch = async (url) => {
  const adresse = new URL(url);
  if (adresse.hostname === "id.twitch.tv") return reponseFactice(200, { access_token: "jeton-test" });
  const point = adresse.pathname.split("/").pop();
  const prevue = reponsesTwitch[point] ?? { status: 200, corps: { data: [] } };
  return reponseFactice(prevue.status ?? 200, prevue.corps ?? null);
};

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

// Modèles factices : la base de test est une liste en mémoire, réglée par chaque test.
let entreesBase = [];
let configServeur = null;
const modeleStreamers = {
  find: async () => entreesBase,
  findOne: async (filtre) => entreesBase.find((e) => e.twitchUsername === filtre.twitchUsername) ?? null,
  create: async () => null,
};
const modeleConfig = { findOne: async () => configServeur, create: async () => null };
// Équipes suivies : liste en mémoire, réglée par les tests « équipes Twitch » (vide ailleurs, donc sans effet).
let equipesBase = [];
const modeleEquipes = {
  find: (filtre) => ({
    lean: async () => equipesBase
      .filter((e) => !filtre?.serverID?.$in || filtre.serverID.$in.includes(e.serverID))
      .map((e) => ({ ...e, membres: [...(e.membres ?? [])], annonces: (e.annonces ?? []).map((a) => ({ ...a })) })),
  }),
  updateOne: async (filtre, maj) => {
    const ligne = equipesBase.find((e) => e._id === filtre._id);
    if (ligne) Object.assign(ligne, maj.$set ?? {});
    return { acknowledged: true, matchedCount: ligne ? 1 : 0 };
  },
};
for (const [nom, exports] of [["TwitchStreamers", modeleStreamers], ["serverConfig", modeleConfig], ["equipeTwitch", modeleEquipes]]) {
  const fichier = path.join(RACINE, "models", `${nom}.js`);
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports, children: [], paths: [] };
}

const { verifierMessageLive, checkMultipleStreamers, handleStreamerOffline, creerSuiviPassages } = require(
  path.join(RACINE, "twitch.js")
);
const { doitExpirerAnnonce, delaiInactiviteJours, decrireDelai, DELAIS_INACTIVITE, construireSelectDelai } =
  require(path.join(RACINE, "utils", "twitchInactivite.js"));

const ROLE = { id: "r1", name: "Live" };

// Faux Discord : le serveur (rôle, salon, membre) et le message de live du bot dans le salon.
function monde({ aLeRole = true, auteurMessage = "bot", membrePresent = true } = {}) {
  const journal = [];
  const rolesDuMembre = new Map(aLeRole ? [[ROLE.id, ROLE]] : []);
  const membre = {
    id: "m1",
    roles: {
      cache: rolesDuMembre,
      add: async (role) => { rolesDuMembre.set(role.id, role); journal.push(`ajout:${role.id}`); },
      remove: async (role) => { rolesDuMembre.delete(role.id); journal.push(`retrait:${role.id}`); },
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
  const envois = [];
  const salon = {
    envois,
    messages: {
      fetch: async (id) => {
        const message = messages.get(id);
        if (!message) throw new Error("message introuvable (test)");
        return message;
      },
    },
    // Annonce de live : le message envoyé reçoit l'identifiant msg2.
    send: async (contenu) => {
      envois.push(contenu);
      return { id: "msg2" };
    },
  };
  const guilde = {
    id: "g1",
    roles: { cache: new Map([[ROLE.id, ROLE]]), fetch: async () => null },
    channels: { cache: new Map([["c1", salon]]) },
    members: {
      cache: new Map(membrePresent ? [["m1", membre]] : []),
      fetch: async () => { throw new Error("membre introuvable (test)"); },
    },
  };
  const bot = { user: { id: "bot" }, guilds: { cache: new Map([["g1", guilde]]) } };
  return { journal, membre, salon, guilde, messages, bot };
}

// Entrée streamer : document factice avec sa sauvegarde comptée.
function entree({ isLive = false, lastLiveAt = new Date(T0), lastMessageId = "msg1" } = {}) {
  const e = {
    twitchUsername: "tbm", discordUserID: "m1", serverID: "g1",
    isLive, lastLiveAt, lastMessageId, startedAt: null,
    currentTitle: null, currentGameName: null, peakViewersCount: 0,
    saves: 0,
  };
  e.save = async () => { e.saves++; };
  return e;
}

// Réglage du serveur : sans le champ, le délai par défaut (7 jours) s'applique.
function configAvecDelai(jours) {
  return {
    serverID: "g1",
    TwitchChannelID: "c1",
    TwitchRoleID: "r1",
    TwitchRoleName: "Live",
    ...(jours === undefined ? {} : { TwitchDelaiInactiviteJours: jours }),
  };
}

// Un passage du message de live seul, à une date donnée.
async function passageMessage(m, e, cfg, maintenant, data = { lastMessageId: e.lastMessageId }) {
  await verifierMessageLive({ streamerEntry: e, bot: m.bot, channel: m.salon, data, serverConfig: cfg, maintenant });
}

// Un passage de la boucle de vérification (une fois par minute en production), avec l'horloge réelle.
async function passageComplet(m, e, cfg, options) {
  entreesBase = [e];
  configServeur = cfg;
  await checkMultipleStreamers(m.bot, "g1", options);
}

// Une date passée, en jours, par rapport à maintenant (la boucle lit l'horloge du système).
function ilYA(jours) {
  return new Date(Date.now() - jours * JOUR);
}

// Un flux Twitch en direct, tel que l'API le renvoie.
function fluxEnLive() {
  return { user_login: "tbm", user_name: "Tbm", title: "Partie", game_id: "1", viewer_count: 5, started_at: new Date().toISOString() };
}

// Silence les erreurs écrites pendant un cas où l'erreur est attendue (API en panne).
async function sansBruit(fn) {
  const erreurOriginale = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = erreurOriginale;
  }
}

let echecs = 0;
async function test(nom, fn) {
  reponsesTwitch = {};
  try {
    await fn();
    console.log(`✔ ${nom}`);
  } catch (erreur) {
    echecs++;
    console.log(`✘ ${nom}\n    ${erreur.message}`);
  }
}

(async () => {
  // Règle du délai du message (fonction pure)
  await test("pas de suppression tant que le délai n'est pas écoulé", () => {
    assert.strictEqual(doitExpirerAnnonce({ enLive: false, dernierLive: T0, maintenant: T0 + 7 * JOUR - 1, jours: 7 }), false);
  });
  await test("suppression dès que le délai est écoulé", () => {
    assert.strictEqual(doitExpirerAnnonce({ enLive: false, dernierLive: T0, maintenant: T0 + 7 * JOUR, jours: 7 }), true);
  });
  await test("jamais pendant un live, jamais si le délai est désactivé, jamais sans date connue", () => {
    assert.strictEqual(doitExpirerAnnonce({ enLive: true, dernierLive: T0, maintenant: T0 + 99 * JOUR, jours: 7 }), false);
    assert.strictEqual(doitExpirerAnnonce({ enLive: false, dernierLive: T0, maintenant: T0 + 99 * JOUR, jours: 0 }), false);
    assert.strictEqual(doitExpirerAnnonce({ enLive: false, dernierLive: null, maintenant: T0 + 99 * JOUR, jours: 7 }), false);
  });

  // Réglage par serveur et textes affichés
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
  await test("/setconfig : le délai vise le message de live, le rôle part à la fin du live", () => {
    assert.ok(decrireDelai(7).includes("suppression du message de live"));
    assert.ok(decrireDelai(7).includes("Le rôle streamer part dès la fin du live"));
    assert.ok(decrireDelai(0).includes("Le rôle streamer part dès la fin du live"));
  });

  // Message de live : il suit le délai du serveur, et seulement lui
  await test("pendant le délai : le message de live reste", async () => {
    const m = monde();
    const e = entree();
    await passageMessage(m, e, configAvecDelai(7), T0 + 3 * JOUR);
    assert.ok(m.messages.has("msg1"), "le message de live doit rester");
    assert.deepStrictEqual(m.journal, []);
  });
  await test("au bout du délai : message supprimé, base mise à jour", async () => {
    const m = monde();
    const e = entree();
    await passageMessage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.ok(!m.messages.has("msg1"));
    assert.strictEqual(e.lastMessageId, null);
    assert.ok(e.saves >= 1, "la base doit être enregistrée");
    assert.deepStrictEqual(m.journal, ["suppression:msg1"]);
  });
  await test("un second passage après l'expiration ne refait rien", async () => {
    const m = monde();
    const e = entree();
    await passageMessage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    const avant = m.journal.length;
    const sauvegardes = e.saves;
    await passageMessage(m, e, configAvecDelai(7), T0 + 8 * JOUR);
    assert.strictEqual(m.journal.length, avant);
    assert.strictEqual(e.saves, sauvegardes);
  });
  await test("délai « Jamais » : le message reste, même après plus d'un an", async () => {
    const m = monde();
    const e = entree();
    await passageMessage(m, e, configAvecDelai(0), T0 + 400 * JOUR);
    assert.deepStrictEqual(m.journal, []);
    assert.ok(m.messages.has("msg1"));
  });
  await test("sans réglage enregistré : suppression au bout de 7 jours, pas avant", async () => {
    const m = monde();
    const e = entree();
    await passageMessage(m, e, configAvecDelai(undefined), T0 + 6 * JOUR);
    assert.deepStrictEqual(m.journal, []);
    await passageMessage(m, e, configAvecDelai(undefined), T0 + 7 * JOUR);
    assert.deepStrictEqual(m.journal, ["suppression:msg1"]);
  });
  await test("streamer en live : le message n'est jamais supprimé, même avec une date ancienne", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: new Date(T0 - 100 * JOUR) });
    await passageMessage(m, e, configAvecDelai(7), T0);
    assert.deepStrictEqual(m.journal, []);
  });
  await test("données d'avant cette version (sans date) : le délai démarre au premier passage", async () => {
    const m = monde();
    const e = entree({ lastLiveAt: null });
    await passageMessage(m, e, configAvecDelai(7), T0);
    assert.deepStrictEqual(m.journal, []);
    assert.strictEqual(e.lastLiveAt.getTime(), T0);
    await passageMessage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.deepStrictEqual(m.journal, ["suppression:msg1"]);
  });
  await test("un message écrit par quelqu'un d'autre n'est jamais supprimé", async () => {
    const m = monde({ auteurMessage: "humain" });
    const e = entree();
    await passageMessage(m, e, configAvecDelai(7), T0 + 7 * JOUR);
    assert.ok(m.messages.has("msg1"));
    assert.strictEqual(e.lastMessageId, null);
  });

  // Rôle streamer : retiré dès que le streamer n'est plus en live, sans attendre le délai
  await test("hors ligne : le rôle part au premier passage, le message reste pendant le délai", async () => {
    const m = monde();
    const e = entree({ lastLiveAt: ilYA(2) });
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(!m.membre.roles.cache.has("r1"), "le rôle doit être retiré");
    assert.ok(m.messages.has("msg1"), "le message de live doit rester pendant le délai");
    assert.deepStrictEqual(m.journal, ["retrait:r1"]);
  });
  await test("fin de live : le rôle part dans le même passage, la fin est datée", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: null });
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(!m.membre.roles.cache.has("r1"), "le rôle doit être retiré à la fin du live");
    assert.ok(m.messages.has("msg1"), "le message de live reste pendant le délai");
    assert.strictEqual(e.isLive, false);
    assert.ok(Math.abs(Date.now() - e.lastLiveAt.getTime()) < 60 * 1000, "la fin du live doit être datée");
    assert.deepStrictEqual(m.journal, ["edition:msg1", "retrait:r1"]);
  });
  await test("en live : le rôle reste", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: null });
    reponsesTwitch.streams = {
      corps: { data: [{ user_login: "tbm", user_name: "Tbm", title: "Partie", game_id: "1", viewer_count: 5, started_at: new Date().toISOString() }] },
    };
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(m.membre.roles.cache.has("r1"), "le rôle doit rester pendant le live");
    assert.deepStrictEqual(m.journal.filter((action) => action.startsWith("retrait")), []);
  });
  await test("API en panne : le rôle et le message restent, rien ne change", async () => {
    const m = monde();
    const e = entree({ lastLiveAt: ilYA(30) });
    reponsesTwitch.streams = { status: 500, corps: null };
    await sansBruit(() => passageComplet(m, e, configAvecDelai(7)));
    assert.ok(m.membre.roles.cache.has("r1"), "sans réponse de Twitch, on ne retire rien");
    assert.ok(m.messages.has("msg1"), "le message de live ne bouge pas non plus");
    assert.deepStrictEqual(m.journal, []);
  });
  await test("hors ligne, rôle déjà absent : aucune action", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ lastLiveAt: ilYA(2) });
    await passageComplet(m, e, configAvecDelai(7));
    assert.deepStrictEqual(m.journal, []);
  });
  await test("délai « Jamais » : le rôle part quand même, le message reste", async () => {
    const m = monde();
    const e = entree({ lastLiveAt: ilYA(400) });
    await passageComplet(m, e, configAvecDelai(0));
    assert.ok(!m.membre.roles.cache.has("r1"));
    assert.ok(m.messages.has("msg1"));
    assert.deepStrictEqual(m.journal, ["retrait:r1"]);
  });
  await test("membre absent du serveur : pas d'erreur, le message suit son délai", async () => {
    const m = monde({ membrePresent: false });
    const e = entree({ lastLiveAt: ilYA(8) });
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(!m.messages.has("msg1"), "le message part une fois le délai écoulé");
    assert.deepStrictEqual(m.journal, ["suppression:msg1"]);
  });

  // Fin de live (message de fin)
  await test("handleStreamerOffline : la fin du live est datée et le message est mis à jour", async () => {
    const m = monde();
    const e = entree({ isLive: true, lastLiveAt: null });
    await handleStreamerOffline(e, m.salon, { isLive: true, lastMessageId: "msg1", currentTitle: "Test", peakViewersCount: 3, startedAt: new Date(T0) }, m.bot);
    assert.strictEqual(e.isLive, false);
    assert.ok(Math.abs(Date.now() - e.lastLiveAt.getTime()) < 60 * 1000, "lastLiveAt doit être la fin du live");
    assert.deepStrictEqual(m.journal, ["edition:msg1"]);
  });

  // Démarrage pendant un live, et rôle absent pendant le live
  await test("démarrage : streamer déjà en live (bot éteint) → le rôle est donné au passage suivant", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await passageComplet(m, e, configAvecDelai(7), { demarrage: true });
    assert.strictEqual(e.isLive, true, "le passage de démarrage marque le live");
    assert.ok(!m.membre.roles.cache.has("r1"), "pas de rôle au premier passage");
    assert.deepStrictEqual(m.journal, []);
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(m.membre.roles.cache.has("r1"), "le rôle doit être donné pendant le live");
    assert.ok(m.journal.includes("ajout:r1"));
  });
  await test("en live, membre sans rôle (absent au moment de l'annonce) : le rôle est rétabli", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: true, lastLiveAt: null });
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(m.membre.roles.cache.has("r1"));
    assert.ok(m.journal.includes("ajout:r1"));
  });
  await test("en live, membre absent du serveur : pas d'erreur, pas de rôle ajouté", async () => {
    const m = monde({ membrePresent: false });
    const e = entree({ isLive: true, lastLiveAt: null });
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await passageComplet(m, e, configAvecDelai(7));
    assert.ok(!m.journal.some((action) => action.startsWith("ajout")));
  });

  // Annonce des lives, et phase de démarrage (un live déjà en cours n'est pas annoncé)
  await test("passage normal : un live qui commence est annoncé", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await passageComplet(m, e, configAvecDelai(7));
    assert.strictEqual(m.salon.envois.length, 1, "une annonce");
    assert.strictEqual(e.isLive, true);
    assert.strictEqual(e.lastMessageId, "msg2", "le message de l'annonce est mémorisé");
  });
  await test("démarrage : un live déjà en cours est noté, sans annonce", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await passageComplet(m, e, configAvecDelai(7), { demarrage: true });
    assert.strictEqual(m.salon.envois.length, 0, "pas d'annonce pour un live commencé avant le démarrage");
    assert.strictEqual(e.isLive, true);
  });
  await test("premier passage sans réponse de Twitch : le live déjà en cours n'est pas annoncé au passage suivant", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    entreesBase = [e];
    configServeur = configAvecDelai(7);
    const suivi = creerSuiviPassages();
    reponsesTwitch.streams = { status: 500, corps: null };
    await sansBruit(() => suivi.passage(m.bot));
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await suivi.passage(m.bot);
    assert.strictEqual(m.salon.envois.length, 0, "le live était déjà en cours au démarrage");
    assert.strictEqual(e.isLive, true);
  });
  await test("passage complet : un live qui commence ensuite est annoncé", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    entreesBase = [e];
    configServeur = configAvecDelai(7);
    const suivi = creerSuiviPassages();
    await suivi.passage(m.bot); // tout le monde est hors ligne : réponse complète, la phase de démarrage prend fin
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await suivi.passage(m.bot);
    assert.strictEqual(m.salon.envois.length, 1);
    assert.strictEqual(e.isLive, true);
  });
  await test("API muette au démarrage : après 10 minutes, les annonces reprennent", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: false, lastLiveAt: null });
    entreesBase = [e];
    configServeur = configAvecDelai(7);
    const debut = Date.now();
    const suivi = creerSuiviPassages(debut);
    reponsesTwitch.streams = { status: 500, corps: null };
    await sansBruit(() => suivi.passage(m.bot, debut));
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    await suivi.passage(m.bot, debut + 11 * 60 * 1000);
    assert.strictEqual(m.salon.envois.length, 1);
  });
  await test("deux passages demandés en même temps : un seul s'exécute", async () => {
    const m = monde({ aLeRole: false });
    const e = entree({ isLive: true, lastLiveAt: null });
    entreesBase = [e];
    configServeur = configAvecDelai(7);
    reponsesTwitch.streams = { corps: { data: [fluxEnLive()] } };
    const fetchOriginal = globalThis.fetch;
    let interrogations = 0;
    globalThis.fetch = async (url, options) => {
      if (new URL(url).searchParams.has("user_login")) interrogations++;
      await new Promise((attente) => setTimeout(attente, 20));
      return fetchOriginal(url, options);
    };
    try {
      const suivi = creerSuiviPassages();
      await Promise.all([suivi.passage(m.bot), suivi.passage(m.bot)]);
    } finally {
      globalThis.fetch = fetchOriginal;
    }
    assert.strictEqual(interrogations, 1, "le second passage ne se lance pas pendant le premier");
  });

  await test("un passage interroge Twitch par lots de 100 logins, sans doublon", async () => {
    const m = monde({ aLeRole: false });
    entreesBase = [];
    for (let i = 0; i < 150; i++) {
      entreesBase.push({ ...entree({ lastMessageId: null }), twitchUsername: `streamer${i}`, discordUserID: null });
    }
    entreesBase.push({ ...entree({ lastMessageId: null }), twitchUsername: "streamer0", discordUserID: null });
    configServeur = configAvecDelai(7);
    reponsesTwitch.streams = { corps: { data: [] } };
    const fetchOriginal = globalThis.fetch;
    const lots = [];
    globalThis.fetch = async (url, options) => {
      const adresse = new URL(url);
      if (adresse.pathname.endsWith("/streams")) lots.push(adresse.searchParams.getAll("user_login"));
      return fetchOriginal(url, options);
    };
    try {
      await creerSuiviPassages().passage(m.bot);
    } finally {
      globalThis.fetch = fetchOriginal;
    }
    assert.deepStrictEqual(lots.map((lot) => lot.length), [100, 50], "150 logins tiennent en deux requêtes");
    assert.strictEqual(new Set(lots.flat()).size, 150, "chaque login n'est demandé qu'une fois");
  });

  await test("un lot en échec ne décide rien pour ses logins, l'autre lot est traité", async () => {
    const m = monde({ aLeRole: false });
    entreesBase = [];
    for (let i = 0; i < 150; i++) {
      entreesBase.push({ ...entree({ lastMessageId: null }), twitchUsername: `streamer${i}`, discordUserID: null });
    }
    configServeur = configAvecDelai(7);
    const fetchOriginal = globalThis.fetch;
    let requetes = 0;
    globalThis.fetch = async (url, options) => {
      const adresse = new URL(url);
      if (!adresse.pathname.endsWith("/streams")) return fetchOriginal(url, options);
      requetes++;
      // Premier lot (streamer0 à streamer99) en panne ; second lot : streamer120 est en direct.
      if (requetes === 1) return reponseFactice(500, null);
      return reponseFactice(200, { data: [{ ...fluxEnLive(), user_login: "streamer120" }] });
    };
    let complet;
    try {
      complet = await sansBruit(() => checkMultipleStreamers(m.bot, "g1"));
    } finally {
      globalThis.fetch = fetchOriginal;
    }
    assert.strictEqual(complet, false, "un lot en échec : le passage suivant doit réessayer");
    const enDirect = entreesBase.find((e) => e.twitchUsername === "streamer120");
    const enPanne = entreesBase.find((e) => e.twitchUsername === "streamer0");
    assert.strictEqual(enDirect.isLive, true, "le streamer du lot qui a répondu est annoncé");
    assert.strictEqual(enPanne.isLive, false, "le streamer du lot en panne n'est pas traité");
    assert.strictEqual(enPanne.saves, 0, "rien n'est enregistré pour le lot en panne");
  });

  await test("un même login suivi sur deux serveurs n'est demandé qu'une fois", async () => {
    const m = monde({ aLeRole: false });
    m.bot.guilds.cache.set("g2", { ...m.guilde, id: "g2" });
    entreesBase = [entree({ isLive: false, lastMessageId: null }), { ...entree({ isLive: false, lastMessageId: null }), serverID: "g2" }];
    configServeur = configAvecDelai(7);
    reponsesTwitch.streams = { corps: { data: [] } };
    const fetchOriginal = globalThis.fetch;
    const lots = [];
    globalThis.fetch = async (url, options) => {
      const adresse = new URL(url);
      if (adresse.pathname.endsWith("/streams")) lots.push(adresse.searchParams.getAll("user_login"));
      return fetchOriginal(url, options);
    };
    try {
      await creerSuiviPassages().passage(m.bot);
    } finally {
      globalThis.fetch = fetchOriginal;
    }
    assert.deepStrictEqual(lots, [["tbm"]], "une seule requête, avec le login une seule fois");
  });

  await test("équipes Twitch : un membre qui passe en direct est annoncé une fois, dans le salon de l'équipe", async () => {
    const m = monde({ aLeRole: false });
    m.bot.channels = { cache: new Map([["c1", m.salon]]) };
    entreesBase = [];
    configServeur = configAvecDelai(7);
    equipesBase = [{
      _id: "eq1", serverID: "g1", equipe: "livecoders", nomAffiche: "Live Coders", salonID: "c1",
      membres: ["alice", "bob"], membresLe: new Date(), initialisee: true, annonces: [],
    }];
    reponsesTwitch.streams = {
      corps: { data: [{ user_login: "alice", user_name: "Alice", title: "Partie", game_name: "Jeu", started_at: "2026-12-15T12:00:00Z" }] },
    };
    const suivi = creerSuiviPassages();
    await suivi.passage(m.bot);
    assert.strictEqual(m.salon.envois.length, 1, "une annonce");
    assert.match(m.salon.envois[0].content, /\*\*Alice\*\* est en direct sur Twitch \(équipe Live Coders\)/);
    assert.deepStrictEqual(equipesBase[0].annonces, [{ login: "alice", debut: "2026-12-15T12:00:00Z" }]);
    await suivi.passage(m.bot);
    assert.strictEqual(m.salon.envois.length, 1, "le même direct n'est pas annoncé deux fois");
  });

  await test("équipes Twitch : la liste des membres est relue auprès de l'API Teams, avec le nom affiché de l'équipe", async () => {
    const m = monde({ aLeRole: false });
    m.bot.channels = { cache: new Map([["c1", m.salon]]) };
    entreesBase = [];
    configServeur = configAvecDelai(7);
    equipesBase = [{
      _id: "eq2", serverID: "g1", equipe: "livecoders", nomAffiche: "Ancien nom", salonID: "c1",
      membres: ["alice"], membresLe: new Date(Date.now() - 60 * 60 * 1000), initialisee: true, annonces: [],
    }];
    reponsesTwitch.teams = {
      corps: { data: [{ team_name: "livecoders", team_display_name: "Live Coders", users: [{ user_id: "1", user_name: "Carole", user_login: "carole" }] }] },
    };
    await creerSuiviPassages().passage(m.bot);
    assert.deepStrictEqual(equipesBase[0].membres, ["carole"]);
    assert.strictEqual(equipesBase[0].nomAffiche, "Live Coders");
  });

  await test("équipes Twitch : Twitch muet, aucune annonce et aucun état changé", async () => {
    const m = monde({ aLeRole: false });
    m.bot.channels = { cache: new Map([["c1", m.salon]]) };
    entreesBase = [];
    configServeur = configAvecDelai(7);
    equipesBase = [{
      _id: "eq3", serverID: "g1", equipe: "livecoders", nomAffiche: "Live Coders", salonID: "c1",
      membres: ["alice"], membresLe: new Date(), initialisee: true, annonces: [],
    }];
    reponsesTwitch.streams = { status: 500, corps: null };
    await sansBruit(() => creerSuiviPassages().passage(m.bot));
    assert.strictEqual(m.salon.envois.length, 0);
    assert.deepStrictEqual(equipesBase[0].annonces, []);
  });

  if (echecs > 0) {
    console.log(`\n${echecs} test(s) en échec`);
    process.exit(1);
  }
  console.log("\nTous les tests du rôle streamer et du message de live passent.");
})();
