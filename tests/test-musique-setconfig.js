"use strict";
// Tests de « Musique » dans /setconfig (utils/musique/setconfigMusique.js), du salon de musique par serveur
// (utils/musique/salonMusique.js) et de la migration de l'ancien salon en dur. Aucun réseau ni base : les modèles sont remplacés.
// Lancement : node tests/test-musique-setconfig.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { ButtonStyle, Collection, EmbedBuilder, MessageFlags } = require("discord.js");

const RACINE = path.join(__dirname, "..");

// Faux modèles : mêmes appels que Mongoose (findOne().lean(), findOneAndUpdate avec upsert, find().lean()).
const configurations = new Map(); // serverID -> document
const musiques = new Map(); // serverId -> document de l'embed de musique
let lectures = 0; // nombre de lectures de la configuration

// Résultat awaitable qui accepte aussi .lean(), comme une requête Mongoose.
const requete = (valeur) => Object.assign(Promise.resolve(valeur), { lean: () => Promise.resolve(valeur) });
const fauxServerConfig = {
  findOne: (filtre) => {
    lectures++;
    return requete(configurations.has(filtre.serverID) ? { ...configurations.get(filtre.serverID) } : null);
  },
  findOneAndUpdate: async (filtre, maj, options = {}) => {
    const existant = configurations.get(filtre.serverID);
    if (!existant && !options.upsert) return null;
    // Comme Mongoose : $setOnInsert ne s'applique qu'à la création du document.
    const doc = { serverID: filtre.serverID, ...existant, ...maj.$set, ...(existant ? {} : maj.$setOnInsert) };
    configurations.set(filtre.serverID, doc);
    return { ...doc };
  },
};
const fauxMusique = {
  // La migration ne lit que les embeds qui ont un salon.
  find: () => requete([...musiques.values()].filter((d) => d.channelId).map((d) => ({ ...d }))),
};

const chargementOrigine = Module._load;
Module._load = function (requeteDemandee) {
  if (requeteDemandee === "../../models/serverConfig") return fauxServerConfig;
  if (requeteDemandee === "../../models/music") return fauxMusique;
  // Les boutons de /setconfig sont testés ici : le menu, lui, a sa propre table de tests (test-harmonie-setconfig).
  if (requeteDemandee === "../menuSetconfig") return { buildBaseSelectMenuRow: (mode) => ({ mode }) };
  return chargementOrigine.apply(this, arguments);
};

const salonMusique = require(path.join(RACINE, "utils", "musique", "salonMusique.js"));
const setconfig = require(path.join(RACINE, "utils", "musique", "setconfigMusique.js"));

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

function serveurFaux(id, salons = []) {
  return { id, name: `Serveur ${id}`, channels: { cache: new Collection(salons.map((s) => [s.id, s])) } };
}

function salonFaux(id, nom) {
  return { id, name: nom, toString: () => `#${nom}` };
}

// Clic sur un bouton ou un menu de /setconfig : chaque réponse est notée dans `reponses`.
function fauxClic({ serveur, valeurs = null, client = null, message = null }) {
  const reponses = [];
  return {
    guild: serveur,
    values: valeurs,
    client,
    message,
    reponses,
    reply: async (options) => { reponses.push({ type: "reply", ...options }); },
    deferReply: async (options) => { reponses.push({ type: "defer", ...options }); },
    editReply: async (options) => { reponses.push({ type: "editReply", ...options }); },
    update: async (options) => { reponses.push({ type: "update", ...options }); },
  };
}

// Message de l'écran : son embed reprend la ligne « Salon actuel », que updateConfigEmbed met à jour.
const ecranAvant = () => ({
  embeds: [new EmbedBuilder().setDescription("🎵丨**𝐔n salon pour les demandes de musique !**\n\n📌 **𝐒alon actuel** : `𝐍on défini`")],
  components: [],
});

test("installation : sans musique démarrée, l'envoi est refusé proprement", async () => {
  // Premier test : aucun démarrage de la musique n'a encore enregistré la pose de l'embed.
  await assert.rejects(() => salonMusique.installerEmbedMusique(salonFaux("C0", "test")), /pas encore démarrée/);
});

test("écran : sans salon, « Ajouter » actif, « Envoyer » et « Réinitialiser » grisés", () => {
  const { embed, boutons: rangee } = setconfig.construireConfigMusique({}, undefined);
  assert.match(embed.toJSON().title, /^`丨𝐂onfiguration .+丨`$/);
  assert.match(embed.toJSON().description, /📌 \*\*𝐒alon actuel\*\* : `𝐍on défini`/);
  const ajouter = rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_BUTTON").toJSON();
  assert.strictEqual(ajouter.label, "𝐀jouter 𝐒alon");
  assert.strictEqual(ajouter.style, ButtonStyle.Success);
  assert.strictEqual(rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_PUSH").toJSON().disabled, true);
  assert.strictEqual(rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_DESAC").toJSON().disabled, true);
});

test("écran : salon réglé, « Modifier », « Envoyer » et « Réinitialiser » actifs, nom affiché", () => {
  const { embed, boutons: rangee } = setconfig.construireConfigMusique({ musiqueChannelID: "C1", musiqueChannelName: "musique" });
  assert.match(embed.toJSON().description, /📌 \*\*𝐒alon actuel\*\* : `musique`/);
  const modifier = rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_BUTTON").toJSON();
  assert.strictEqual(modifier.label, "𝐌odifier 𝐒alon");
  assert.strictEqual(modifier.style, ButtonStyle.Primary);
  assert.strictEqual(rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_PUSH").toJSON().disabled, false);
  assert.strictEqual(rangee.components.find((b) => b.toJSON().custom_id === "MUSIQUE_DESAC").toJSON().disabled, false);
});

test("écran : sans nom enregistré, le nom du salon vient du cache du serveur", () => {
  const { embed } = setconfig.construireConfigMusique({ musiqueChannelID: "C1" }, "ancien-nom");
  assert.match(embed.toJSON().description, /`ancien-nom`/);
});

test("salon choisi : enregistré avec son nom, et lu à nouveau depuis la base", async () => {
  const id = "G-choix";
  const salon = salonFaux("C-choix", "musique");
  const serveur = serveurFaux(id, [salon]);
  await salonMusique.invaliderSalonMusique(id);
  assert.strictEqual(await salonMusique.lireSalonMusique(id), null, "aucun salon au départ");

  const clic = fauxClic({ serveur, valeurs: ["C-choix"], message: ecranAvant() });
  await setconfig.enregistrerSalonMusique(clic);
  assert.strictEqual(configurations.get(id).musiqueChannelID, "C-choix");
  assert.strictEqual(configurations.get(id).musiqueChannelName, "musique");
  assert.strictEqual(configurations.get(id).serverName, `Serveur ${id}`, "serverName est renseigné à la création");
  assert.match(clic.reponses[0].embeds[0].toJSON().description, /`musique`/);
  assert.strictEqual(await salonMusique.lireSalonMusique(id), "C-choix", "le cache est mis à jour après le choix");
});

test("« Réinitialiser » : le salon est retiré, les demandes ne sont plus acceptées", async () => {
  const id = "G-reset";
  configurations.set(id, { serverID: id, serverName: "R", musiqueChannelID: "C-reset", musiqueChannelName: "reset" });
  await salonMusique.invaliderSalonMusique(id);
  assert.strictEqual(await salonMusique.lireSalonMusique(id), "C-reset");

  const clic = fauxClic({ serveur: serveurFaux(id), message: ecranAvant() });
  await setconfig.reinitialiserSalonMusique(clic);
  assert.strictEqual(configurations.get(id).musiqueChannelID, null);
  assert.strictEqual(await salonMusique.lireSalonMusique(id), null, "plus de salon après la réinitialisation");
  assert.match(clic.reponses[0].embeds[0].toJSON().description, /`𝐍on défini`/);
});

test("« Envoyer » sans salon : message clair, rien n'est posté", async () => {
  const id = "G-envoi-vide";
  configurations.set(id, { serverID: id, serverName: "E" });
  const posts = [];
  salonMusique.enregistrerInstallationEmbed(async (salon) => { posts.push(salon.id); return true; });

  const clic = fauxClic({ serveur: serveurFaux(id), client: { channels: { fetch: async () => null } } });
  await setconfig.envoyerEmbedMusiqueMaintenant(clic);
  assert.strictEqual(clic.reponses[0].type, "reply");
  assert.match(clic.reponses[0].content, /Aucun salon pour la musique/);
  assert.strictEqual(clic.reponses[0].flags, MessageFlags.Ephemeral);
  assert.deepStrictEqual(posts, []);
});

test("« Envoyer » : l'embed est demandé pour le salon configuré, la réponse le nomme", async () => {
  const id = "G-envoi";
  configurations.set(id, { serverID: id, serverName: "E", musiqueChannelID: "C-envoi", musiqueChannelName: "musique" });
  const salon = salonFaux("C-envoi", "musique");
  const posts = [];
  salonMusique.enregistrerInstallationEmbed(async (s) => { posts.push(s.id); return true; });

  const clic = fauxClic({ serveur: serveurFaux(id), client: { channels: { fetch: async (idSalon) => (idSalon === "C-envoi" ? salon : null) } } });
  await setconfig.envoyerEmbedMusiqueMaintenant(clic);
  assert.deepStrictEqual(posts, ["C-envoi"]);
  assert.deepStrictEqual(clic.reponses.map((r) => r.type), ["defer", "editReply"]);
  assert.match(clic.reponses[1].content, /envoyé dans #musique/);
});

test("« Envoyer » : si l'embed ne peut pas être posté, la réponse le dit", async () => {
  const id = "G-envoi-echec";
  configurations.set(id, { serverID: id, serverName: "E", musiqueChannelID: "C-echec", musiqueChannelName: "musique" });
  salonMusique.enregistrerInstallationEmbed(async () => false);

  const clic = fauxClic({ serveur: serveurFaux(id), client: { channels: { fetch: async () => salonFaux("C-echec", "musique") } } });
  await setconfig.envoyerEmbedMusiqueMaintenant(clic);
  assert.match(clic.reponses[1].content, /pas pu poster/);
});

test("« Envoyer » : salon supprimé, message clair", async () => {
  const id = "G-envoi-supprime";
  configurations.set(id, { serverID: id, serverName: "E", musiqueChannelID: "C-supprime", musiqueChannelName: "musique" });
  salonMusique.enregistrerInstallationEmbed(async () => true);

  const clic = fauxClic({ serveur: serveurFaux(id), client: { channels: { fetch: async () => null } } });
  await setconfig.envoyerEmbedMusiqueMaintenant(clic);
  assert.match(clic.reponses[1].content, /introuvable/);
});

test("lecture du salon : une seule lecture en base par serveur, ensuite le cache", async () => {
  const id = "G-cache";
  configurations.set(id, { serverID: id, serverName: "C", musiqueChannelID: "C-cache" });
  await salonMusique.invaliderSalonMusique(id);
  const avant = lectures;
  for (let i = 0; i < 3; i++) assert.strictEqual(await salonMusique.lireSalonMusique(id), "C-cache");
  assert.strictEqual(lectures - avant, 1, "une seule lecture pour trois messages");
});

test("migration : un serveur déjà en service garde le salon de son embed", async () => {
  const id = "G-migre";
  musiques.set(id, { serverId: id, channelId: "C-ancien", messageId: "M-1" });
  configurations.set(id, { serverID: id, serverName: "Migré" });
  await salonMusique.invaliderSalonMusique(id);
  const bot = {
    channels: { cache: new Collection([["C-ancien", salonFaux("C-ancien", "musique-ancienne")]]) },
    guilds: { cache: new Collection() },
  };
  await salonMusique.migrerSalonMusique(bot);
  assert.strictEqual(configurations.get(id).musiqueChannelID, "C-ancien");
  assert.strictEqual(configurations.get(id).musiqueChannelName, "musique-ancienne");
  assert.strictEqual(await salonMusique.lireSalonMusique(id), "C-ancien");
});

test("migration : un salon déjà choisi dans /setconfig n'est pas écrasé", async () => {
  const id = "G-deja";
  musiques.set(id, { serverId: id, channelId: "C-vieux", messageId: "M-2" });
  configurations.set(id, { serverID: id, serverName: "Déjà", musiqueChannelID: "C-nouveau", musiqueChannelName: "nouveau" });
  await salonMusique.migrerSalonMusique({ channels: { cache: new Collection() }, guilds: { cache: new Collection() } });
  assert.strictEqual(configurations.get(id).musiqueChannelID, "C-nouveau");
});

test("migration : serveur sans document de configuration, créé avec le nom du serveur", async () => {
  const id = "G-sans-config";
  musiques.set(id, { serverId: id, channelId: "C-trois", messageId: "M-3" });
  configurations.delete(id);
  const bot = {
    channels: { cache: new Collection() },
    guilds: { cache: new Collection([[id, { id, name: "Trois" }]]) },
  };
  await salonMusique.migrerSalonMusique(bot);
  assert.strictEqual(configurations.get(id).serverName, "Trois");
  assert.strictEqual(configurations.get(id).musiqueChannelID, "C-trois");
});

test("migration : après « Réinitialiser », la migration ne rétablit pas l'ancien salon au redémarrage", async () => {
  const id = "G-reset-redemarrage";
  musiques.set(id, { serverId: id, channelId: "C-ancien-reset", messageId: "M-4" });
  configurations.set(id, { serverID: id, serverName: "Reset", musiqueChannelID: null, musiqueChannelName: null });
  await salonMusique.invaliderSalonMusique(id);
  await salonMusique.migrerSalonMusique({ channels: { cache: new Collection() }, guilds: { cache: new Collection() } });
  assert.strictEqual(configurations.get(id).musiqueChannelID, null, "le salon réinitialisé reste retiré");
  assert.strictEqual(await salonMusique.lireSalonMusique(id), null, "les demandes restent refusées");
});

test("lecture : un changement pendant la lecture n'est pas gardé en cache", async () => {
  const id = "G-course";
  configurations.set(id, { serverID: id, serverName: "Course", musiqueChannelID: "C-avant" });
  await salonMusique.invaliderSalonMusique(id);
  // La lecture part avec l'ancien salon ; le salon change pendant qu'elle attend la base.
  const lectureEnCours = salonMusique.lireSalonMusique(id);
  configurations.set(id, { serverID: id, serverName: "Course", musiqueChannelID: "C-apres" });
  salonMusique.invaliderSalonMusique(id);
  await lectureEnCours;
  assert.strictEqual(await salonMusique.lireSalonMusique(id), "C-apres", "l'ancienne valeur n'est pas restée en cache");
});

test("choix d'un salon disparu entre-temps : rien n'est changé, l'écran reprend le salon enregistré", async () => {
  const id = "G-disparu";
  configurations.set(id, { serverID: id, serverName: "D", musiqueChannelID: "C-garde", musiqueChannelName: "garde" });
  const clic = fauxClic({ serveur: serveurFaux(id, []), valeurs: ["C-fantome"], message: ecranAvant() });
  await setconfig.enregistrerSalonMusique(clic);
  assert.strictEqual(configurations.get(id).musiqueChannelID, "C-garde");
  assert.strictEqual(clic.reponses[0].type, "update");
  assert.match(clic.reponses[0].embeds[0].toJSON().description, /`garde`/);
});

async function executerTests() {
  let reussis = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      reussis++;
      console.log(`  ok  ${nom}`);
    } catch (erreur) {
      console.log(`  KO  ${nom}\n      ${String(erreur.stack || erreur).split("\n").slice(0, 4).join("\n      ")}`);
    }
  }
  console.log(reussis === tests.length ? `Tous les tests passent (${reussis}).` : `${reussis}/${tests.length} tests réussis`);
  process.exit(reussis === tests.length ? 0 : 1);
}

executerTests();
