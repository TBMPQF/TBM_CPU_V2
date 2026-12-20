"use strict";
// Tests de music.js (demande dans le salon, embed, AutoDJ) avec DisTube, Discord et MongoDB simulés.
// Lancement : npm test (ou node tests/test-music.js depuis la racine du dépôt).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { EventEmitter } = require("events");

const FAKE_DIR = path.join(__dirname, "fake-recherche");
const LOG = path.join(os.tmpdir(), `tbm-music-${process.pid}.log`);
process.env.YTDLP_DIR = FAKE_DIR;
process.env.FAKE_LOG = LOG;
fs.chmodSync(path.join(FAKE_DIR, "yt-dlp"), 0o755);

const RACINE = process.env.RACINE || path.join(__dirname, "..");
const SALON_ID = "1136327173343559810";
const SERVEUR_ID = "900000000000000001";
// Identifiant d'un membre du serveur : DisTube ne garde le demandeur que pour un vrai GuildMember (identifiants Discord).
const MEMBRE_ID = "900000000000000003";

// Mongoose n'est pas chargé ici : les modèles de la musique sont remplacés par des faux.
const documents = new Map(); // serverId -> document
const fauxModele = {
  findOne: async (filtre) => (documents.has(filtre.serverId) ? { ...documents.get(filtre.serverId) } : null),
  // Comme Mongoose : seuls les champs fournis sont mis à jour, le reste du document est conservé.
  findOneAndUpdate: async (filtre, maj) => {
    documents.set(filtre.serverId, { ...documents.get(filtre.serverId), ...maj });
    return { ...documents.get(filtre.serverId) };
  },
  updateOne: async (filtre, maj, options = {}) => {
    const existant = documents.get(filtre.serverId);
    if (!existant && !options.upsert) return { modifiedCount: 0 };
    documents.set(filtre.serverId, { serverId: filtre.serverId, ...existant, ...maj.$set });
    return { modifiedCount: existant ? 1 : 0 };
  },
  find: async (filtre) => [...documents.values()]
    .filter((doc) => Object.entries(filtre).every(([champ, valeur]) => doc[champ] === valeur))
    .map((doc) => ({ ...doc })),
};
// Favoris (❤️ et « -playlist ») : même contrat que le modèle musiqueFavori, dans l'ordre où ils ont été ajoutés.
const favoris = [];
// Panne simulée de la base : la création d'un favori échoue, et le bouton ne doit pas changer.
let panneFavori = false;
const correspond = (filtre) => (f) => Object.entries(filtre).every(([champ, valeur]) => f[champ] === valeur);
const fauxFavori = {
  find: (filtre) => {
    let resultats = favoris.filter(correspond(filtre)).map((f) => ({ ...f }));
    const curseur = {
      sort: (ordre) => {
        const [champ, sens] = Object.entries(ordre)[0];
        resultats = resultats.sort((a, b) => (a[champ] - b[champ]) * sens);
        return curseur;
      },
      lean: async () => resultats,
    };
    return curseur;
  },
  findOneAndDelete: async (filtre) => {
    const index = favoris.findIndex(correspond(filtre));
    return index === -1 ? null : favoris.splice(index, 1)[0];
  },
  // Comme l'index unique de Mongoose : une seule musique par serveur.
  create: async (doc) => {
    if (panneFavori) throw new Error("base indisponible");
    const doublon = favoris.some((f) => f.serverId === doc.serverId && f.songKey === doc.songKey);
    if (doublon) throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    favoris.push({ ...doc });
    return { ...doc };
  },
  exists: async (filtre) => (favoris.some(correspond(filtre)) ? { _id: "favori" } : null),
};
const chargementOrigine = Module._load;
Module._load = function (requete) {
  if (requete === "./models/music") return fauxModele;
  if (requete === "./models/musiqueFavori") return fauxFavori;
  return chargementOrigine.apply(this, arguments);
};

const musique = require(path.join(RACINE, "music.js"));
const { extracteurYtDlp } = require(path.join(RACINE, "utils/distube.js"));
const { Song, Queue, DisTube } = require("distube");
const { Client, ButtonStyle } = require("discord.js");

const FIXTURE_MAKINA = {
  _type: "playlist",
  entries: [
    { id: "SHORT000001", title: "Makina Time #shorts", duration: 40, channel: "Chaine A" },
    { id: "LIVE0000001", title: "Makina Time en direct", duration: null, is_live: true, channel: "Chaine L" },
    { id: "MAKINA00001", title: "Makina Time (Official Video)", duration: 215, channel: "Artiste M" },
    { id: "MAKINA00002", title: "Makina Time autre", duration: 180, channel: "Artiste N" },
  ],
};
const FIXTURE_SUIVANTE = {
  _type: "playlist",
  entries: [{ id: "REL00000001", title: "Artiste B - Autre titre (Official Audio)", duration: 200, channel: "Artiste B" }],
};

const VARIABLES_FAUSSES = ["FAKE_YT_JSON", "FAKE_YT_ERREUR", "FAKE_SC_JSON", "FAKE_SC_ERREUR", "FAKE_LIEN_JSON", "FAKE_LIEN_ERREUR", "RECHERCHE_SOUNDCLOUD"];
function reinitialiser() {
  for (const variable of VARIABLES_FAUSSES) delete process.env[variable];
  documents.clear();
  favoris.length = 0;
  panneFavori = false;
  fs.rmSync(LOG, { force: true });
}
const lireAppels = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean) : []);

const vocalA = { id: "VOCAL-A", name: "Salon A", permissionsFor: () => ({ has: () => true }) };
const vocalB = { id: "VOCAL-B", name: "Salon B", permissionsFor: () => ({ has: () => true }) };

// Faux DisTube : enregistre les lectures demandées. Une lecture crée la file et la connexion, comme DisTube.
class FauxDisTube extends EventEmitter {
  constructor() {
    super();
    this.appels = [];
    this.file = null;
    this.connexion = undefined;
    this.surLecture = null; // rappel du test : le bot rejoint le salon
    this.voices = { get: () => this.connexion, leave: () => { this.connexion = undefined; } };
  }
  on(evenement, gestionnaire) {
    super.on(evenement, gestionnaire);
    return this;
  }
  getQueue() {
    return this.file;
  }
  async play(vocal, chanson, options) {
    this.appels.push({ vocal, chanson, options });
    if (!this.file) this.file = { songs: [], textChannel: options?.textChannel, playing: true, paused: false, previousSongs: [] };
    this.file.songs.push(chanson);
    this.connexion = { connection: {} };
    this.surLecture?.(vocal);
  }
  pause() { }
  resume() { }
  stop() { }
  async skip() { }
}

let compteur = 0;
function creerMessage(contenu, salon) {
  const message = { id: `M${++compteur}`, contenu, channel: salon, supprime: false };
  message.edit = async (nouveau) => {
    message.contenu = nouveau;
    return message;
  };
  message.delete = async () => {
    message.supprime = true;
  };
  return message;
}

function creerSalon(serveur) {
  const messages = new Map();
  const envois = [];
  const salon = {
    id: SALON_ID,
    guild: serveur,
    envois,
    send: async (contenu) => {
      const message = creerMessage(contenu, salon);
      messages.set(message.id, message);
      envois.push(message);
      return message;
    },
    messages: {
      fetch: async (id) => {
        if (!messages.has(id)) throw new Error("Unknown Message");
        return messages.get(id);
      },
    },
  };
  return salon;
}

function creerMessageUtilisateur(salon, serveur, texte, vocal) {
  const message = {
    id: `U${++compteur}`,
    author: { id: MEMBRE_ID, bot: false },
    content: texte,
    channel: salon,
    guild: serveur,
    member: { id: MEMBRE_ID, user: { id: MEMBRE_ID }, guild: { id: SERVEUR_ID }, voice: { channel: vocal } },
    reactions: [],
    supprime: false,
  };
  message.react = async (emoji) => {
    message.reactions.push(emoji);
    return message;
  };
  message.delete = async () => {
    message.supprime = true;
  };
  return message;
}

// Une instance du bot neuve pour chaque test : bot, DisTube, serveur et salon.
function nouvelleInstance({ vocalBot = null } = {}) {
  const serveur = {
    id: SERVEUR_ID,
    name: "Serveur test",
    iconURL: () => "https://cdn.example.test/icone.png",
    members: { me: { id: "BOT", voice: { channel: vocalBot } } },
    channels: { fetch: async () => salon },
  };
  const salon = creerSalon(serveur);
  const bot = new EventEmitter();
  bot.guilds = { fetch: async () => serveur };
  const distube = new FauxDisTube();
  musique(bot, distube);
  return {
    bot,
    distube,
    serveur,
    salon,
    gestionnaireMessage: bot.listeners("messageCreate")[0],
    gestionnaireInteraction: bot.listeners("interactionCreate")[0],
  };
}

const descriptionDuDernierEnvoi = (salon) => {
  const dernier = salon.envois[salon.envois.length - 1];
  return dernier?.contenu?.embeds?.[0]?.data?.description ?? "";
};

// Libellé du bouton principal (▶️ ou ⏸️) de la dernière mise à jour de l'embed.
const libelleBouton = (salon) => salon.envois[salon.envois.length - 1]?.contenu?.components?.[0]?.components?.[0]?.data?.label ?? "";

// Clic d'un membre sur un bouton de l'embed.
function interactionBouton(identifiant, serveur, salon, vocal) {
  return {
    isButton: () => true,
    customId: identifiant,
    guild: serveur,
    member: { voice: { channel: vocal } },
    channel: salon,
    user: { id: "USER1" },
    deferred: false,
    replied: false,
    deferUpdate: async () => { },
    followUp: async () => { },
  };
}

// Vraie file de DisTube (classe Queue : pause, reprise, arrêt et verrou de chargement réels). Seule la voix est factice.
let vraiDisTube = null;
function creerVraieFile(salon) {
  vraiDisTube ??= new DisTube(new Client({ intents: ["Guilds", "GuildVoiceStates"] }), { plugins: [] });
  const voix = {
    id: SERVEUR_ID,
    appels: [],
    pause() { voix.appels.push("pause"); },
    unpause() { voix.appels.push("unpause"); },
    stop() { voix.appels.push("stop"); },
    setSelfDeaf() { },
    leave() { },
    destroy() { },
  };
  const file = new Queue(vraiDisTube, voix, salon);
  file.songs.push(extracteurYtDlp.creerChanson(
    { id: "CURRENT0001", title: "Makina Time (Official Video)", webpage_url: "https://www.youtube.com/watch?v=CURRENT0001", duration: 215, extractor: "youtube", uploader: "Artiste M" },
    { member: { id: "USER1" } }
  ));
  file.playing = true; // ce que fait Queue.play() au lancement de la première musique
  return { file, voix };
}

const tests = [];
const test = (nom, fn) => tests.push({ nom, fn });

test("demande avec un vocal, sans file : la musique attend dans l'embed, le bot ne rejoint pas le salon", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance();
  const message = creerMessageUtilisateur(salon, serveur, "makina time", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0, "rien ne doit démarrer sans ▶️");
  assert.equal(distube.connexion, undefined, "le bot ne doit pas rejoindre le salon vocal");
  assert.equal(serveur.members.me.voice.channel, null);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("Makina Time"), descriptionDuDernierEnvoi(salon));
  assert.ok(documents.has(SERVEUR_ID), "l'embed doit être enregistré en base");
  assert.equal(message.supprime, true);
  assert.ok(lireAppels().some((a) => a.endsWith("ytsearch5:makina time")), lireAppels().join("\n"));
});

test("demande sans vocal : la musique attend dans l'embed (lancement avec ▶️)", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance();
  const message = creerMessageUtilisateur(salon, serveur, "makina time attente", null);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("Makina Time"), descriptionDuDernierEnvoi(salon));
  assert.ok(documents.has(SERVEUR_ID), "l'embed doit être enregistré en base");
  assert.equal(message.supprime, true);
});

test("recherche indisponible : message d'erreur, aucune lecture", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  process.env.FAKE_SC_ERREUR = "1";
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance();
  const message = creerMessageUtilisateur(salon, serveur, "recherche en panne", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("indisponible"), descriptionDuDernierEnvoi(salon));
  assert.equal(message.supprime, true);
});

test("aucun résultat : message clair, aucune lecture", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = '{"_type":"playlist","entries":[]}';
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance();
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "rien du tout", vocalA));
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("résultat trouvé"), descriptionDuDernierEnvoi(salon));
});

test("playlist : refusée sans appel à yt-dlp", async () => {
  reinitialiser();
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance();
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "https://www.youtube.com/playlist?list=PL123abc", vocalA));
  assert.equal(distube.appels.length, 0);
  assert.equal(lireAppels().length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("playlists"), descriptionDuDernierEnvoi(salon));
});

test("lien vers une vidéo : une seule vidéo (--no-playlist), attend dans l'embed puis ▶️ la lance", async () => {
  reinitialiser();
  const { gestionnaireMessage, gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance();
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "https://youtu.be/LIEN00000AA", vocalA));
  assert.equal(distube.appels.length, 0, "le lien attend dans l'embed");
  assert.ok(lireAppels().some((a) => a.includes("--no-playlist")), lireAppels().join("\n"));
  await gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  assert.equal(distube.appels.length, 1);
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=LIEN00000AA");
});

test("file dans un autre salon vocal : demande refusée (🔒)", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false };
  const message = creerMessageUtilisateur(salon, serveur, "makina time salon", vocalB);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.deepEqual(message.reactions, ["🔒"]);
});

test("file dans le même salon vocal : la musique rejoint la file", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false };
  const message = creerMessageUtilisateur(salon, serveur, "makina time file", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 1);
  assert.equal(distube.appels[0].vocal, vocalA);
  assert.deepEqual(message.reactions, []);
});

test("embed supprimé à la main : il est reposté et la base pointe vers le nouveau", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { gestionnaireMessage, salon, serveur } = nouvelleInstance();
  documents.set(SERVEUR_ID, { serverId: SERVEUR_ID, channelId: SALON_ID, messageId: "FANTOME" });
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "makina time embed supprime", null));
  const dernier = salon.envois[salon.envois.length - 1];
  assert.equal(documents.get(SERVEUR_ID).messageId, dernier.id);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("Makina Time"), descriptionDuDernierEnvoi(salon));
});

test("AutoDJ : la musique suivante est lue à partir des informations de la recherche", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_SUIVANTE);
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  // Activer l'AutoDJ comme le bouton 🔁.
  await gestionnaireInteraction({
    isButton: () => true,
    customId: "AUTODJ_TOGGLE",
    guild: serveur,
    member: { voice: { channel: vocalA } },
    channel: salon,
    user: { id: "USER1" },
    deferred: false,
    replied: false,
    deferUpdate: async () => { },
    followUp: async () => { },
  });
  // Le morceau se lance, puis se termine : l'AutoDJ doit proposer le suivant.
  const courante = extracteurYtDlp.creerChanson(
    { id: "CURRENT0001", title: "Makina Time (Official Video)", webpage_url: "https://www.youtube.com/watch?v=CURRENT0001", duration: 215, extractor: "youtube", uploader: "Artiste M" },
    { member: { id: "USER1" } }
  );
  const file = { songs: [courante], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  distube.file = file;
  distube.emit("playSong", file, courante);
  distube.emit("finish", file);
  const debut = Date.now();
  while (distube.appels.length === 0 && Date.now() - debut < 3000) await new Promise((r) => setTimeout(r, 20));
  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.ok(distube.appels[0].chanson instanceof Song);
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=REL00000001");
});

// Attend qu'une condition soit vraie : l'AutoDJ tourne en tâche de fond après l'événement « finish ».
async function attendre(condition, delaiMs = 3000) {
  const debut = Date.now();
  while (!condition() && Date.now() - debut < delaiMs) await new Promise((r) => setTimeout(r, 20));
}

// Une musique se lance puis se termine : c'est ce que fait DisTube quand la file est vide.
// Les titres et artistes de ces tests sont uniques : le cache de recherche garde les résultats entre les tests.
function terminerMorceau(distube, salon, { identifiant, titre, artiste }) {
  const courante = extracteurYtDlp.creerChanson(
    { id: identifiant, title: titre, webpage_url: `https://www.youtube.com/watch?v=${identifiant}`, duration: 215, extractor: "youtube", uploader: artiste },
    { member: { id: "USER1" } }
  );
  const file = { songs: [courante], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  distube.file = file;
  distube.emit("playSong", file, courante);
  distube.emit("finish", file);
}

const annonceAutoDj = (salon) => salon.envois.some((m) => /aucune musique/.test(m.contenu?.embeds?.[0]?.data?.description ?? ""));

test("AutoDJ : sans autre chanson, joue une variante de la même chanson au lieu de quitter", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "ORBSHORT001", title: "Orbite Lointaine #shorts", duration: 40, channel: "Groupe Orbite" },
      { id: "ORBLIVE0001", title: "Orbite Lointaine en direct", duration: null, is_live: true, channel: "Groupe Orbite" },
      { id: "ORBREMIX001", title: "Orbite Lointaine (Remix)", duration: 240, channel: "Groupe Orbite" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));

  terminerMorceau(distube, salon, { identifiant: "ORBCURRENT1", titre: "Orbite Lointaine (Official Video)", artiste: "Groupe Orbite" });
  await attendre(() => distube.appels.length > 0);

  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=ORBREMIX001");
});

test("AutoDJ : une autre chanson de l'artiste passe avant une variante, et la recherche vise l'artiste", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "AURREMIX001", title: "Aurore Boreale (Remix)", duration: 240, channel: "Groupe Aurore" },
      { id: "AURAUTRE001", title: "Groupe Aurore - Autre chanson (Official Audio)", duration: 200, channel: "Groupe Aurore" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));

  terminerMorceau(distube, salon, { identifiant: "AURCURRENT1", titre: "Aurore Boreale (Official Video)", artiste: "Groupe Aurore" });
  await attendre(() => distube.appels.length > 0);

  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=AURAUTRE001");
  const recherches = lireAppels().filter((ligne) => ligne.includes("ytsearch"));
  assert.match(recherches[0] ?? "", /groupe aurore/i, "la première recherche doit viser l'artiste, pas le titre");
});

test("AutoDJ : rien à enchaîner, le salon est prévenu avant que le bot quitte le vocal", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "SILSHORT001", title: "Silence Radio #shorts", duration: 40, channel: "Groupe Silence" },
      { id: "SILLIVE0001", title: "Silence Radio en direct", duration: null, is_live: true, channel: "Groupe Silence" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  distube.connexion = { connection: {} }; // le bot est bien dans le salon vocal

  terminerMorceau(distube, salon, { identifiant: "SILCURRENT1", titre: "Silence Radio (Official Video)", artiste: "Groupe Silence" });
  await attendre(() => distube.connexion === undefined && annonceAutoDj(salon));

  assert.equal(distube.appels.length, 0, "rien à lancer");
  assert.ok(annonceAutoDj(salon), "le salon doit savoir pourquoi le bot part");
  assert.equal(distube.connexion, undefined, "le bot quitte le vocal après l'annonce");
});

test("▶️ sur des musiques en attente : la première démarre, les suivantes rejoignent la file", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE_MAKINA);
  const { bot, distube, salon, serveur, gestionnaireMessage } = nouvelleInstance();
  distube.surLecture = (vocal) => {
    serveur.members.me.voice.channel = vocal;
  };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "makina time un", null));
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "makina time deux", null));
  assert.equal(distube.appels.length, 0);
  const gestionnaireInteraction = bot.listeners("interactionCreate")[0];
  await gestionnaireInteraction({
    isButton: () => true,
    customId: "PLAY_PAUSE_TOGGLE",
    guild: serveur,
    member: { voice: { channel: vocalA } },
    channel: salon,
    deferred: false,
    replied: false,
    deferUpdate: async () => { },
    followUp: async () => { },
  });
  assert.equal(distube.appels.length, 2, lireAppels().join("\n"));
  assert.ok(distube.appels.every((a) => a.vocal === vocalA), "les musiques doivent rejoindre le salon du demandeur");
  assert.ok(distube.appels.every((a) => a.chanson instanceof Song && a.chanson.url === "https://www.youtube.com/watch?v=MAKINA00001"));
});

test("pause cliquée pendant le chargement : rien avant la fin du chargement, puis mise en pause", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const { file, voix } = creerVraieFile(salon);
  distube.file = file;
  // DisTube.play() tient la file pendant tout le chargement : on pose le même verrou.
  file._taskQueue.queuing(true);
  const clic = gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(file.paused, false, "rien ne doit être marqué en pause pendant le chargement");
  assert.deepEqual(voix.appels, [], "la voix ne doit pas être touchée pendant le chargement");
  file._taskQueue.resolve(); // fin du chargement
  await clic;
  assert.equal(file.paused, true);
  assert.deepEqual(voix.appels, ["pause"]);
  assert.equal(libelleBouton(salon), "▶️", "le bouton doit montrer ▶️ : la musique est en pause");
});

test("⏸️ puis ▶️ : la lecture se met en pause puis reprend, le bouton suit", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const { file, voix } = creerVraieFile(salon);
  distube.file = file;
  await gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  assert.equal(file.paused, true);
  assert.deepEqual(voix.appels, ["pause"], "la voix doit être mise en pause : c'est elle qui arrête le son");
  assert.equal(libelleBouton(salon), "▶️");
  await gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  assert.equal(file.paused, false);
  assert.deepEqual(voix.appels, ["pause", "unpause"]);
  assert.equal(libelleBouton(salon), "⏸️");
});

test("⏹️ : la file est arrêtée et vidée, la voix est coupée", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const { file, voix } = creerVraieFile(salon);
  distube.file = file;
  await gestionnaireInteraction(interactionBouton("STOP_MUSIC", serveur, salon, vocalA));
  assert.equal(file.stopped, true);
  assert.deepEqual(voix.appels, ["stop"]);
  assert.equal(file.songs.length, 0);
});

test("AutoDJ : le mode activé ou désactivé est enregistré en base", async () => {
  reinitialiser();
  const { gestionnaireInteraction, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  assert.equal(documents.get(SERVEUR_ID)?.autoDj, true);
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  assert.equal(documents.get(SERVEUR_ID)?.autoDj, false);
});

test("⏹️ : le mode AutoDJ activé est aussi éteint en base", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const { file } = creerVraieFile(salon);
  distube.file = file;
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  assert.equal(documents.get(SERVEUR_ID)?.autoDj, true);
  await gestionnaireInteraction(interactionBouton("STOP_MUSIC", serveur, salon, vocalA));
  assert.equal(documents.get(SERVEUR_ID)?.autoDj, false);
});

test("redémarrage : le mode AutoDJ enregistré en base est rétabli au démarrage", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [{ id: "REDEM000001", title: "Groupe Redemarrage - Suite (Official Audio)", duration: 200, channel: "Groupe Redemarrage" }],
  });
  documents.set(SERVEUR_ID, { serverId: SERVEUR_ID, channelId: SALON_ID, messageId: "AVANT", autoDj: true });
  const { distube, salon } = nouvelleInstance({ vocalBot: vocalA });
  await new Promise((resolve) => setImmediate(resolve)); // la lecture du mode se fait juste après la création du bot
  terminerMorceau(distube, salon, { identifiant: "REDCURRENT1", titre: "Redemarrage Test (Official Video)", artiste: "Groupe Redemarrage" });
  await attendre(() => distube.appels.length > 0);
  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=REDEM000001");
});

test("sans mode AutoDJ enregistré en base, la fin d'un morceau ne relance rien", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [{ id: "NOAUTO00001", title: "Sans Relance - Titre (Official Audio)", duration: 200, channel: "Groupe Sans Relance" }],
  });
  documents.set(SERVEUR_ID, { serverId: SERVEUR_ID, channelId: SALON_ID, messageId: "AVANT", autoDj: false });
  const { distube, salon } = nouvelleInstance({ vocalBot: vocalA });
  await new Promise((resolve) => setImmediate(resolve));
  terminerMorceau(distube, salon, { identifiant: "NOAUTOCUR01", titre: "Sans Relance (Official Video)", artiste: "Groupe Sans Relance" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(distube.appels.length, 0, lireAppels().join("\n"));
});

test("message vide : effacé sans recherche", async () => {
  reinitialiser();
  const { gestionnaireMessage, salon, serveur } = nouvelleInstance();
  const message = creerMessageUtilisateur(salon, serveur, "   ", vocalA);
  await gestionnaireMessage(message);
  assert.equal(message.supprime, true);
  assert.equal(lireAppels().length, 0);
});

// ❤️ et « -playlist » : les favoris sont propres au serveur (l'état du bouton est commun à tous ses membres).
function ajouterFavori(serveurId, titre, identifiant) {
  favoris.push({
    serverId: serveurId,
    songKey: identifiant,
    songId: identifiant,
    title: titre,
    url: `https://www.youtube.com/watch?v=${identifiant}`,
    duration: 200,
    thumbnail: null,
    uploader: "Artiste",
    addedAt: new Date(Date.UTC(2024, 0, 1) + favoris.length * 1000),
  });
}

// Clic d'un membre sur ❤️ : le panneau (editReply) et le message privé éventuel (followUp) sont notés à part.
const cliqueFavori = (serveur, salon, suivis) => ({
  ...interactionBouton("FAVORI_MUSIC", serveur, salon, vocalA),
  user: { id: MEMBRE_ID },
  editReply: async (contenu) => { suivis.miseAJour.push(contenu); },
  followUp: async (contenu) => { suivis.reponses.push(contenu.content); },
});

// Bouton ❤️ d'une ligne de boutons (mise à jour du panneau ou du seul bouton).
const boutonFavori = (contenu) => contenu.components[0].components.find((b) => b.data.custom_id === "FAVORI_MUSIC").data;

test("❤️ : la musique en cours devient favorite du serveur, le bouton passe en ❤️ rouge, sans reposter le panneau", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = creerVraieFile(salon).file;
  const suivis = { miseAJour: [], reponses: [] };
  const envoisAvant = salon.envois.length;
  await gestionnaireInteraction(cliqueFavori(serveur, salon, suivis));
  assert.equal(favoris.length, 1);
  assert.equal(favoris[0].songKey, "CURRENT0001");
  assert.equal(favoris[0].serverId, SERVEUR_ID);
  assert.equal("userId" in favoris[0], false, "le favori n'est pas propre à une personne");
  assert.equal(salon.envois.length, envoisAvant, "le panneau n'est pas reposté");
  assert.equal(suivis.miseAJour.length, 1);
  assert.equal("embeds" in suivis.miseAJour[0], false, "l'embed reste le même : seul le bouton change");
  assert.match(boutonFavori(suivis.miseAJour[0]).label, /\u2764/);
  assert.equal(boutonFavori(suivis.miseAJour[0]).style, ButtonStyle.Danger);
  assert.deepEqual(suivis.reponses, [], "aucun message : le bouton suffit");
});

test("❤️ à nouveau : la musique n'est plus en favori, le bouton repasse en 💔 gris", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = creerVraieFile(salon).file;
  const suivis = { miseAJour: [], reponses: [] };
  await gestionnaireInteraction(cliqueFavori(serveur, salon, suivis));
  await gestionnaireInteraction(cliqueFavori(serveur, salon, suivis));
  assert.equal(favoris.length, 0);
  assert.match(boutonFavori(suivis.miseAJour[1]).label, /\u{1F494}/u);
  assert.equal(boutonFavori(suivis.miseAJour[1]).style, ButtonStyle.Secondary);
});

test("❤️ sans musique en cours : message clair, rien n'est enregistré", async () => {
  reinitialiser();
  const { gestionnaireInteraction, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const suivis = { miseAJour: [], reponses: [] };
  await gestionnaireInteraction(cliqueFavori(serveur, salon, suivis));
  assert.match(suivis.reponses[0], /n'est en cours de lecture/);
  assert.equal(favoris.length, 0);
  assert.equal(suivis.miseAJour.length, 0);
});

test("❤️ : si la base ne répond pas, un message privé le dit et le bouton ne change pas", async () => {
  reinitialiser();
  panneFavori = true;
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = creerVraieFile(salon).file;
  const suivis = { miseAJour: [], reponses: [] };
  await gestionnaireInteraction(cliqueFavori(serveur, salon, suivis));
  assert.match(suivis.reponses[0], /pas pu être enregistré/);
  assert.equal(suivis.miseAJour.length, 0);
  assert.equal(favoris.length, 0);
});

test("-playlist sans favori : une notice, aucune recherche ni lecture", async () => {
  reinitialiser();
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.equal(lireAppels().length, 0, "« -playlist » est une commande, pas une recherche");
  assert.ok(descriptionDuDernierEnvoi(salon).includes("encore en favori"), descriptionDuDernierEnvoi(salon));
  assert.equal(message.supprime, true);
});

test("-playlist : lance les favoris du serveur dans l'ordre où ils ont été ajoutés, sans ceux d'un autre serveur", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, "Deuxieme", "FAVDEUX0002");
  ajouterFavori(SERVEUR_ID, "Troisieme", "FAVTROIS003");
  ajouterFavori("900000000000000009", "Pas la mienne", "FAVAUTRE004");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  distube.surLecture = (vocal) => { serveur.members.me.voice.channel = vocal; };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist", vocalA));
  assert.deepEqual(distube.appels.map((a) => a.chanson.url), [
    "https://www.youtube.com/watch?v=FAVPREM0001",
    "https://www.youtube.com/watch?v=FAVDEUX0002",
    "https://www.youtube.com/watch?v=FAVTROIS003",
  ]);
  assert.ok(distube.appels.every((a) => a.vocal === vocalA), "le bot rejoint le salon de l'auteur");
  assert.ok(descriptionDuDernierEnvoi(salon).includes("lancé(s)"), descriptionDuDernierEnvoi(salon));
});

test("-playlist melange : toutes les musiques sont lancées, dans un ordre mélangé", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, "Deuxieme", "FAVDEUX0002");
  ajouterFavori(SERVEUR_ID, "Troisieme", "FAVTROIS003");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  distube.surLecture = (vocal) => { serveur.members.me.voice.channel = vocal; };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist melange", vocalA));
  assert.deepEqual(distube.appels.map((a) => a.chanson.url).sort(), [
    "https://www.youtube.com/watch?v=FAVDEUX0002",
    "https://www.youtube.com/watch?v=FAVPREM0001",
    "https://www.youtube.com/watch?v=FAVTROIS003",
  ]);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("ordre mélangé"), descriptionDuDernierEnvoi(salon));
});

test("-playlist avec une file en cours dans le même salon : les favoris s'ajoutent à la suite", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, "Deuxieme", "FAVDEUX0002");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist", vocalA));
  assert.equal(distube.appels.length, 2);
  assert.ok(distube.appels.every((a) => a.vocal === vocalA));
  assert.ok(descriptionDuDernierEnvoi(salon).includes("ajouté(s) à la file"), descriptionDuDernierEnvoi(salon));
});

test("-playlist depuis un autre salon vocal que la file : demande refusée (🔒)", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", vocalB);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.deepEqual(message.reactions, ["🔒"]);
});

test("-playlist sans être dans un salon vocal : on demande de rejoindre un salon", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist", null));
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("salon vocal"), descriptionDuDernierEnvoi(salon));
});

test("-playlist avec une option inconnue : l'aide est affichée, rien n'est lancé", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist bizarre", vocalA));
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("possibles"), descriptionDuDernierEnvoi(salon));
});

test("la barre de contrôle : ❤️ rouge si la musique en cours est en favori du serveur, 💔 gris sinon", async () => {
  reinitialiser();
  const { distube, salon } = nouvelleInstance({ vocalBot: vocalA });
  const { file } = creerVraieFile(salon);
  distube.file = file;
  distube.emit("playSong", file, file.songs[0]);
  await attendre(() => salon.envois.length > 0);
  const boutons = () => salon.envois[salon.envois.length - 1].contenu.components[0].components;
  assert.deepEqual(boutons().map((b) => b.data.custom_id), ["PLAY_PAUSE_TOGGLE", "NEXT_MUSIC", "STOP_MUSIC", "AUTODJ_TOGGLE", "FAVORI_MUSIC"]);
  assert.match(boutons()[4].data.label, /\u{1F494}/u);
  assert.equal(boutons()[4].data.style, ButtonStyle.Secondary);
  // Un membre a déjà mis la musique en favori : au passage suivant, le panneau montre ❤️ rouge pour tout le monde.
  ajouterFavori(SERVEUR_ID, "Courante", "CURRENT0001");
  distube.emit("playSong", file, file.songs[0]);
  await attendre(() => boutons()[4].data.style === ButtonStyle.Danger);
  assert.match(boutons()[4].data.label, /\u2764/);
  assert.equal(boutons()[4].data.style, ButtonStyle.Danger);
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
  fs.rmSync(LOG, { force: true });
  console.log(`\n${reussis}/${tests.length} tests réussis`);
  process.exit(reussis === tests.length ? 0 : 1);
})();
