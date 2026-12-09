"use strict";
// Tests du suivi vocal (temps et XP) : arrivées, départs, mutes, redémarrages et plantages.
// Lancement : node tests/test-vocal.js (depuis la racine du dépôt). Horloge et minuteurs virtuels, base en
// mémoire, Discord simulé : aucun réseau, aucune base réelle.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const MIN = 60 * 1000;

// Bibliothèques réelles chargées avant de figer le temps et les minuteurs.
const { ChannelType } = require("discord.js");
require("moment-timezone");

// Horloge et minuteurs virtuels. Tirage d'XP fixe : base 5, soit 5 XP par tirage.
let t = 0;
Date.now = () => t;
Math.random = () => 0;
let minuteurs = [];
let sequence = 1;
function planifier(periodique) {
  return (fn, ms = 0) => {
    const minuteur = { id: sequence++, fn, ms, quand: t + ms, periodique };
    minuteurs.push(minuteur);
    return minuteur;
  };
}
global.setInterval = planifier(true);
global.setTimeout = planifier(false);
global.clearInterval = (m) => { minuteurs = minuteurs.filter((x) => x !== m); };
global.clearTimeout = global.clearInterval;

async function avancerA(cible) {
  for (;;) {
    const libres = minuteurs.filter((m) => m.quand <= cible).sort((a, b) => a.quand - b.quand || a.id - b.id);
    if (libres.length === 0) break;
    const m = libres[0];
    t = m.quand;
    if (m.periodique) m.quand = t + m.ms;
    else minuteurs = minuteurs.filter((x) => x !== m);
    await m.fn();
  }
  t = cible;
}

// Base factice : Levels (User) et In Vocals (InVocal).
function correspond(doc, filtre) {
  return Object.entries(filtre).every(([champ, condition]) => {
    const valeur = doc[champ];
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      if ("$nin" in condition) return !condition.$nin.includes(valeur);
      if ("$in" in condition) return condition.$in.includes(valeur);
      throw new Error(`Opérateur non géré par le faux modèle : ${Object.keys(condition)}`);
    }
    return valeur === condition;
  });
}
function appliquer(doc, maj, creation) {
  for (const [champ, v] of Object.entries(maj.$inc || {})) doc[champ] = (Number(doc[champ]) || 0) + v;
  for (const [champ, v] of Object.entries(maj.$set || {})) doc[champ] = v;
  if (creation) for (const [champ, v] of Object.entries(maj.$setOnInsert || {})) doc[champ] = v;
}
function creerCollection() {
  const docs = [];
  const trouver = (filtre) => docs.find((d) => correspond(d, filtre));
  return {
    docs,
    async findOne(filtre) {
      const d = trouver(filtre);
      return d ? { ...d } : null;
    },
    async findOneAndUpdate(filtre, maj) {
      const d = trouver(filtre);
      if (!d) return null;
      appliquer(d, maj, false);
      return { ...d };
    },
    async updateOne(filtre, maj = {}, options = {}) {
      const d = trouver(filtre);
      if (d) {
        appliquer(d, maj, false);
        return { modifiedCount: 1 };
      }
      if (!options.upsert) return { modifiedCount: 0 };
      const nouveau = { ...filtre };
      appliquer(nouveau, maj, true);
      docs.push(nouveau);
      return { modifiedCount: 0, upsertedCount: 1 };
    },
    async deleteOne(filtre) {
      const i = docs.findIndex((d) => correspond(d, filtre));
      if (i >= 0) docs.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
    async deleteMany(filtre) {
      let n = 0;
      for (let i = docs.length - 1; i >= 0; i--) {
        if (correspond(docs[i], filtre)) {
          docs.splice(i, 1);
          n++;
        }
      }
      return { deletedCount: n };
    },
  };
}
const User = creerCollection();
const InVocal = creerCollection();
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}
remplacer("models/experience.js", User);
remplacer("models/inVocal.js", InVocal);
remplacer("models/levelUp.js", async () => {});

// Discord simulé : trois membres (X, Y, Z) dans un même salon vocal.
class Collec extends Map {
  filter(fn) {
    const r = new Collec();
    for (const [k, v] of this) if (fn(v, k, this)) r.set(k, v);
    return r;
  }
}
function nouveauMonde() {
  const guild = { id: "G", name: "Serveur", afkChannelId: null, members: { cache: new Collec() }, channels: { cache: new Collec() } };
  const salon = { id: "V", name: "Vocal", type: ChannelType.GuildVoice, parentId: null, members: new Collec() };
  guild.channels.cache.set(salon.id, salon);
  const bot = { guilds: { cache: new Collec() } };
  bot.guilds.cache.set(guild.id, guild);
  return { bot, guild, salon };
}
function creerMembre(guild, id) {
  const membre = {
    id,
    user: { bot: false, tag: `${id}#0` },
    guild,
    voice: { channel: null, channelId: null, selfMute: false, selfDeaf: false, serverMute: false, serverDeaf: false, selfVideo: false, streaming: false },
  };
  guild.members.cache.set(id, membre);
  return membre;
}
function instantane(m) {
  const v = m.voice;
  return {
    member: m, guild: m.guild, channel: v.channel, channelId: v.channelId,
    selfMute: v.selfMute, selfDeaf: v.selfDeaf, serverMute: v.serverMute, serverDeaf: v.serverDeaf,
    selfVideo: v.selfVideo, streaming: v.streaming,
  };
}

// Un "processus" du bot : modules rechargés à chaque démarrage, base et Discord conservés.
function charger() {
  for (const f of ["models/shared.js", "Events/voiceStateUpdate.js"]) {
    delete require.cache[require.resolve(path.join(RACINE, f))];
  }
  return {
    shared: require(path.join(RACINE, "models", "shared.js")),
    vsu: require(path.join(RACINE, "Events", "voiceStateUpdate.js")),
  };
}

// Démarrage tel que Events/ready.js le fait : reprise du suivi, puis passages périodiques.
async function demarrer(ctx) {
  ctx.up = false;
  ({ shared: ctx.shared, vsu: ctx.vsu } = charger());
  const ancrage = await ctx.shared.restaurerSuiviVocal(ctx.bot);
  ctx.shared.initializeXpDistributionInterval(ctx.bot, ancrage);
  ctx.up = true;
}

async function appliquerEvenement(ctx, ev) {
  if (ev.t === "demarrage") return demarrer(ctx);
  if (ev.t === "arret") {
    ctx.up = false;
    minuteurs = [];
    return;
  }
  if (ev.t === "controle") {
    ctx.releves = { ...ctx.releves, ...ev.fn() };
    return;
  }
  const m = ctx.membres[ev.id];
  const avant = instantane(m);
  if (ev.t === "rejoint") {
    ctx.salon.members.set(m.id, m);
    m.voice.channel = ctx.salon;
    m.voice.channelId = ctx.salon.id;
  } else if (ev.t === "quitte") {
    ctx.salon.members.delete(m.id);
    m.voice.channel = null;
    m.voice.channelId = null;
  } else if (ev.t === "mute") {
    m.voice.selfMute = ev.on;
  }
  // Le bot ne voit l'événement que s'il tourne : pendant un arrêt, Discord change quand même.
  if (ctx.up) await ctx.vsu.execute(avant, instantane(m));
}

async function jouer(evenements) {
  t = 0;
  minuteurs = [];
  User.docs.length = 0;
  InVocal.docs.length = 0;
  for (const id of ["X", "Y", "Z"]) {
    User.docs.push({ userID: id, serverID: "G", username: id, serverName: "S", xp: 0, careerXP: 0, voiceTime: 0, level: 0, messageCount: 0, vocalCreditedAt: null });
  }
  const { bot, guild, salon } = nouveauMonde();
  const membres = {};
  for (const id of ["X", "Y", "Z"]) membres[id] = creerMembre(guild, id);
  const ctx = { bot, salon, membres, up: false, vsu: null, shared: null, releves: {} };
  for (const ev of [...evenements].sort((a, b) => a.a - b.a)) {
    await avancerA(ev.a * MIN);
    await appliquerEvenement(ctx, ev);
  }
  return { docs: User.docs, releves: ctx.releves };
}

// attendu : { membre: [minutes créditées, tirages d'XP] }
function verifier({ docs }, attendu) {
  for (const [id, [minutes, tirages]] of Object.entries(attendu)) {
    const doc = docs.find((d) => d.userID === id);
    assert.strictEqual(doc.voiceTime, minutes * 60, `${id} : ${doc.voiceTime / 60} min crédité(es) au lieu de ${minutes}`);
    assert.strictEqual(doc.xp, tirages * 5, `${id} : ${doc.xp / 5} tirage(s) au lieu de ${tirages}`);
  }
}

const J = (a, id) => ({ a, t: "rejoint", id });
const Q = (a, id) => ({ a, t: "quitte", id });
const M = (a, id, on) => ({ a, t: "mute", id, on });
const DEM = (a) => ({ a, t: "demarrage" });
const ARR = (a) => ({ a, t: "arret" });
const CTRL = (a, fn) => ({ a, t: "controle", fn });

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
  console.log("Crédit de temps (utils/experience.js)");

  await test("crédit de temps : l'instant jusqu'auquel il est compté est enregistré", async () => {
    const { ajouterTempsVocal } = require(path.join(RACINE, "utils", "experience.js"));
    User.docs.length = 0;
    User.docs.push({ userID: "A", serverID: "G", voiceTime: 0, vocalCreditedAt: null });
    await ajouterTempsVocal(User, { userID: "A", serverID: "G", secondes: 90, jusquA: new Date(42 * MIN) });
    assert.strictEqual(User.docs[0].voiceTime, 90);
    assert.strictEqual(User.docs[0].vocalCreditedAt.getTime(), 42 * MIN);
  });

  console.log("Suivi vocal (models/shared.js, Events/voiceStateUpdate.js)");

  await test("référence sans redémarrage : chacun compte 60 min et 8 tirages", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), Q(60, "X"), Q(60, "Y"), Q(60, "Z")]),
      { X: [60, 8], Y: [60, 8], Z: [60, 8] });
  });

  await test("arrêt puis redémarrage immédiat : aucun temps ni tirage perdu", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), ARR(10), DEM(10), Q(60, "X"), Q(60, "Y"), Q(60, "Z")]),
      { X: [60, 8], Y: [60, 8], Z: [60, 8] });
  });

  await test("arrêt de 2 min : le temps de l'arrêt est rattrapé et le rythme des tirages est gardé", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), ARR(10), DEM(12), Q(60, "X"), Q(60, "Y"), Q(60, "Z")]),
      { X: [60, 8], Y: [60, 8], Z: [60, 8] });
  });

  await test("départ pendant l'arrêt : pas de crédit pour l'absent, pas de fiche vocal orpheline", async () => {
    const r = await jouer([
      DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), ARR(10), Q(11, "X"), DEM(12),
      CTRL(13, () => ({ fichesX: InVocal.docs.filter((d) => d.discordId === "X").length })),
      Q(60, "Y"), Q(60, "Z"),
    ]);
    verifier(r, { X: [7, 1], Y: [60, 8], Z: [60, 8] });
    assert.strictEqual(r.releves.fichesX, 0, "fiche InVocal de X restée après le redémarrage");
  });

  await test("plantage long : le rattrapage est limité à 10 min", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), ARR(10), DEM(130), Q(140, "X"), Q(140, "Y"), Q(140, "Z")]),
      { X: [27, 3], Y: [27, 3], Z: [27, 3] });
  });

  await test("premier arrivé seul : compté dès qu'un second le rejoint", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(20, "Z"), Q(60, "Y"), Q(60, "Z")]), { Y: [40, 6], Z: [40, 6] });
  });

  await test("membre muet avant le redémarrage : pas recrédité au redémarrage", async () => {
    verifier(await jouer([
      DEM(0), J(0, "Y"), J(0, "Z"), J(0, "X"), M(20, "X", true), ARR(30), DEM(30),
      Q(60, "X"), Q(60, "Y"), Q(60, "Z"),
    ]), { X: [20, 2], Y: [60, 8], Z: [60, 8] });
  });

  await test("duo : le départ de l'un arrête le compte de l'autre, qui ne compte plus seul", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "X"), Q(30, "Y"), Q(60, "X")]), { Y: [30, 4], X: [30, 4] });
  });

  await test("duo : le dernier segment de celui qui part est compté", async () => {
    verifier(await jouer([DEM(0), J(0, "Y"), J(0, "X"), Q(30, "X"), Q(60, "Y")]), { X: [30, 4], Y: [30, 4] });
  });

  if (echecs) {
    console.error(`\n${echecs} test(s) en échec`);
    process.exit(1);
  }
  console.log("\nTous les tests du suivi vocal passent");
})();
