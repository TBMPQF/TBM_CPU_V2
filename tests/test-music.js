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
// Filtres comme Mongoose : égalité, ou { $in: [...] } pour une liste de valeurs.
const correspond = (filtre) => (f) => Object.entries(filtre).every(([champ, valeur]) => (
  valeur && typeof valeur === "object" && "$in" in valeur ? valeur.$in.includes(f[champ]) : f[champ] === valeur
));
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
  // « -playlist setting » : suppression d'une liste de favoris (retrait par menu, « Tout retirer »).
  deleteMany: async (filtre) => {
    const garder = favoris.filter((f) => !correspond(filtre)(f));
    const deletedCount = favoris.length - garder.length;
    favoris.splice(0, favoris.length, ...garder);
    return { deletedCount };
  },
  // Comme l'index unique de Mongoose : une seule musique par personne et par serveur.
  create: async (doc) => {
    const doublon = favoris.some((f) => f.serverId === doc.serverId && f.userId === doc.userId && f.songKey === doc.songKey);
    if (doublon) throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    favoris.push({ ...doc });
    return { ...doc };
  },
};
// Salon de musique par serveur (/setconfig) : par défaut, le salon des tests ; chaque test peut le changer.
const configurations = new Map(); // serverID -> document
const fauxServerConfig = {
  findOne: (filtre) => ({ lean: async () => (configurations.has(filtre.serverID) ? { ...configurations.get(filtre.serverID) } : null) }),
};

const chargementOrigine = Module._load;
Module._load = function (requete) {
  if (requete === "./models/music") return fauxModele;
  if (requete === "./models/musiqueFavori") return fauxFavori;
  if (requete === "../../models/music") return fauxModele;
  if (requete === "../../models/serverConfig") return fauxServerConfig;
  return chargementOrigine.apply(this, arguments);
};

const musique = require(path.join(RACINE, "music.js"));
const { extracteurYtDlp } = require(path.join(RACINE, "utils/distube.js"));
const { Song, Queue, DisTube } = require("distube");
const { Client } = require("discord.js");
const { construireEmbedBase, ligneBaseLecture } = require(path.join(RACINE, "utils/musique/embedBase.js"));
const { invaliderSalonMusique, installerEmbedMusique } = require(path.join(RACINE, "utils/musique/salonMusique.js"));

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
  configurations.clear();
  configurations.set(SERVEUR_ID, { musiqueChannelID: SALON_ID });
  invaliderSalonMusique(SERVEUR_ID);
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
  const message = { id: `M${++compteur}`, contenu, channel: salon, supprime: false, deletable: true };
  message.edit = async (nouveau) => {
    message.contenu = nouveau;
    return message;
  };
  message.delete = async () => {
    message.supprime = true;
  };
  return message;
}

function creerSalon(serveur, identifiant = SALON_ID) {
  const messages = new Map();
  const envois = [];
  const salon = {
    id: identifiant,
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

// Dernier panneau de musique (celui qui porte les boutons) : les notices, sans boutons, ne le remplacent pas.
const dernierPanneau = (salon) => [...salon.envois].reverse().find((message) => message.contenu?.components?.length)?.contenu;
const descriptionDuPanneau = (salon) => dernierPanneau(salon)?.embeds?.[0]?.data?.description ?? "";
const libelleBoutonPanneau = (salon) => dernierPanneau(salon)?.components?.[0]?.components?.[0]?.data?.label ?? "";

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

test("AutoDJ : seulement des variantes de la chanson en cours : rien n'est relancé, le salon est prévenu", async () => {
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
  distube.connexion = { connection: {} }; // le bot est bien dans le salon vocal

  terminerMorceau(distube, salon, { identifiant: "ORBCURRENT1", titre: "Orbite Lointaine (Official Video)", artiste: "Groupe Orbite" });
  await attendre(() => distube.connexion === undefined && annonceAutoDj(salon));

  assert.equal(distube.appels.length, 0, "un remix de la même chanson n'est pas relancé");
  assert.ok(annonceAutoDj(salon), "le salon doit savoir pourquoi le bot part");
  assert.equal(distube.connexion, undefined, "le bot quitte le vocal après l'annonce");
});

test("AutoDJ : une chanson déjà jouée, même sous un autre clip ou en remix, n'est jamais reprise", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "DIXUNE00001", title: "Groupe Dix - Chanson Une (Official Video)", duration: 200, channel: "Groupe Dix" },
      { id: "DIXREMIX001", title: "Groupe Dix - Chanson Une (Remix)", duration: 210, channel: "Groupe Dix" },
      { id: "DIXDEUX0001", title: "Groupe Dix - Chanson Deux (Official Audio)", duration: 190, channel: "Groupe Dix" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));

  terminerMorceau(distube, salon, { identifiant: "DIXCURRENT1", titre: "Groupe Dix - Chanson Une (Official Video)", artiste: "Groupe Dix" });
  await attendre(() => distube.appels.length > 0);
  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=DIXDEUX0001", "l'autre chanson, pas un autre clip de la première");

  // La chanson lancée se termine : il ne reste que des versions de « Chanson Une » et la chanson déjà jouée.
  terminerMorceau(distube, salon, { identifiant: "DIXDEUX0001", titre: "Groupe Dix - Chanson Deux (Official Audio)", artiste: "Groupe Dix" });
  await attendre(() => annonceAutoDj(salon));
  assert.equal(distube.appels.length, 1, "aucune nouvelle lecture");
  assert.ok(annonceAutoDj(salon), "le salon est prévenu quand il n'y a plus rien de nouveau");
});

test("AutoDJ : « la danse des canards - Léman » : la recherche vise Léman, la même chanson sous une autre chaîne est écartée", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "CANARDVER01", title: "La danse des canards (Official Audio)", duration: 200, channel: "Autre chaine" },
      { id: "LEMANAUTRE1", title: "Léman - Petit poisson (Official Audio)", duration: 180, channel: "Léman" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));

  // Titre « chanson - artiste » : c'est la chaîne qui publie (Léman) qui désigne l'artiste.
  terminerMorceau(distube, salon, { identifiant: "LEMANCURR01", titre: "la danse des canards - Léman", artiste: "Léman" });
  await attendre(() => distube.appels.length > 0);

  assert.equal(distube.appels.length, 1, lireAppels().join("\n"));
  assert.equal(distube.appels[0].chanson.url, "https://www.youtube.com/watch?v=LEMANAUTRE1", "une autre chanson de Léman, pas une autre version de la même");
  const recherches = lireAppels().filter((ligne) => ligne.includes("ytsearch"));
  assert.ok(recherches.length > 0, "une recherche a été faite");
  assert.ok(recherches.every((ligne) => /l.man/i.test(ligne)), "les recherches visent l'artiste, jamais le titre :\n" + recherches.join("\n"));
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

// Les minuteries d'une durée donnée sont notées sans être attendues : le test vérifie le délai, puis l'effet à l'échéance.
// Une minuterie annulée avant son échéance (clearTimeout, comme la recherche yt-dlp) n'est plus comptée.
function enregistrerMinuterie(delai) {
  const vraiSetTimeout = globalThis.setTimeout;
  const vraiClearTimeout = globalThis.clearTimeout;
  const attentes = [];
  globalThis.setTimeout = (fonction, duree, ...args) => {
    if (duree !== delai) return vraiSetTimeout(fonction, duree, ...args);
    const minuterie = { fonction, unref() { } };
    attentes.push(minuterie);
    return minuterie;
  };
  globalThis.clearTimeout = (minuterie) => {
    const rang = attentes.indexOf(minuterie);
    if (rang === -1) return vraiClearTimeout(minuterie);
    attentes.splice(rang, 1);
  };
  return {
    nombre: () => attentes.length,
    declencher: () => attentes.shift().fonction(),
    restaurer: () => {
      globalThis.setTimeout = vraiSetTimeout;
      globalThis.clearTimeout = vraiClearTimeout;
    },
  };
}

test("AutoDJ : l'annonce « aucune musique » disparaît au bout de 20 secondes, le temps d'être lue", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [
      { id: "TEMPSSHORT1", title: "Temps Court #shorts", duration: 40, channel: "Groupe Temps" },
      { id: "TEMPSLIVE01", title: "Temps Court en direct", duration: null, is_live: true, channel: "Groupe Temps" },
    ],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  distube.connexion = { connection: {} }; // le bot est bien dans le salon vocal

  const minuterie = enregistrerMinuterie(20000);
  try {
    terminerMorceau(distube, salon, { identifiant: "TEMPSCURR01", titre: "Temps Court (Official Video)", artiste: "Groupe Temps" });
    await attendre(() => annonceAutoDj(salon) && minuterie.nombre() > 0);

    const annonce = salon.envois.find((m) => /aucune musique/.test(m.contenu?.embeds?.[0]?.data?.description ?? ""));
    assert.equal(minuterie.nombre(), 1, "une seule minuterie de 20 secondes : celle de l'annonce");
    assert.equal(annonce.supprime, false, "l'annonce reste à l'écran pendant 20 secondes");
    minuterie.declencher();
    assert.equal(annonce.supprime, true, "l'annonce disparaît à l'échéance");
  } finally {
    minuterie.restaurer();
  }
});

test("AutoDJ : la musique suivante qui ne démarre pas est annoncée, et cette annonce disparaît aussi au bout de 20 secondes", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify({
    _type: "playlist",
    entries: [{ id: "PANNESUIV01", title: "Panne Suivante (Official Audio)", duration: 200, channel: "Groupe Panne" }],
  });
  const { distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocalA });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocalA));
  distube.connexion = { connection: {} };
  distube.play = async () => { throw new Error("lecture refusée pour le test"); };

  const minuterie = enregistrerMinuterie(20000);
  try {
    terminerMorceau(distube, salon, { identifiant: "PANNECOUR01", titre: "Panne Courante (Official Video)", artiste: "Groupe Panne" });
    const annoncePanne = () => salon.envois.find((m) => /pas pu/.test(m.contenu?.embeds?.[0]?.data?.description ?? ""));
    await attendre(() => annoncePanne() && minuterie.nombre() > 0);

    const annonce = annoncePanne();
    assert.ok(annonce, "l'annonce « pas pu démarrer » doit être postée dans le salon");
    assert.equal(minuterie.nombre(), 1, "une seule minuterie de 20 secondes : celle de l'annonce");
    assert.equal(annonce.supprime, false, "l'annonce reste à l'écran pendant 20 secondes");
    minuterie.declencher();
    assert.equal(annonce.supprime, true, "l'annonce disparaît à l'échéance");
  } finally {
    minuterie.restaurer();
  }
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

// Salon vocal du bot, avec le bot et les personnes indiquées : la liste des membres dit si le bot est seul.
function salonVocalAvec(identifiants) {
  const membres = new Map([["BOT", { id: "BOT", user: { bot: true } }]]);
  for (const identifiant of identifiants) membres.set(identifiant, { id: identifiant, user: { bot: false } });
  return { id: "VOCAL-SEUL", name: "Salon seul", permissionsFor: () => ({ has: () => true }), members: membres };
}

// Discord signale qu'un membre entre dans le salon vocal du bot ou en sort (voiceStateUpdate).
function membreEntreOuSort(bot, serveur, vocal, membre, entre) {
  if (entre) vocal.members.set(membre.id, membre);
  else vocal.members.delete(membre.id);
  const avant = { guild: serveur, member: membre, channelId: entre ? null : vocal.id };
  const apres = { guild: serveur, member: membre, channelId: entre ? vocal.id : null };
  bot.emit("voiceStateUpdate", avant, apres);
}

const annonceDeDepart = (salon) => salon.envois.find((m) => /personne dans le salon vocal/.test(m.contenu?.embeds?.[0]?.data?.description ?? ""));

test("bot seul dans son salon vocal : après 2 minutes, la musique s'arrête, l'AutoDJ s'éteint et le bot quitte, le salon est prévenu", async () => {
  reinitialiser();
  const vocal = salonVocalAvec(["USER1"]);
  const { bot, distube, salon, serveur, gestionnaireInteraction } = nouvelleInstance({ vocalBot: vocal });
  await gestionnaireInteraction(interactionBouton("AUTODJ_TOGGLE", serveur, salon, vocal));
  assert.equal(documents.get(SERVEUR_ID)?.autoDj, true);
  const { file } = creerVraieFile(salon);
  distube.file = file;
  distube.connexion = { connection: {} }; // le bot est dans son salon vocal
  const minuterie = enregistrerMinuterie(120000);
  const minuterieAnnonce = enregistrerMinuterie(20000);
  try {
    distube.emit("playSong", file, file.songs[0]);
    assert.equal(minuterie.nombre(), 0, "une personne est là : pas de compte à rebours");

    membreEntreOuSort(bot, serveur, vocal, { id: "USER1", user: { bot: false } }, false);
    await attendre(() => minuterie.nombre() === 1);
    assert.equal(minuterie.nombre(), 1, "le compte à rebours démarre dès que la personne sort");
    assert.ok(distube.connexion, "le bot reste dans le salon pendant le compte à rebours");

    minuterie.declencher();
    await attendre(() => distube.connexion === undefined);
    assert.equal(file.stopped, true, "la musique est arrêtée");
    assert.equal(documents.get(SERVEUR_ID)?.autoDj, false, "l'AutoDJ est éteint en base");
    const annonce = annonceDeDepart(salon);
    assert.ok(annonce, "le salon est prévenu avant le départ");
    assert.equal(minuterieAnnonce.nombre(), 1, "l'annonce de départ disparaît au bout de 20 secondes");
    minuterieAnnonce.declencher();
    assert.equal(annonce.supprime, true);
  } finally {
    minuterieAnnonce.restaurer();
    minuterie.restaurer();
  }
});

test("bot seul : une personne qui revient avant la fin des 2 minutes annule le départ", async () => {
  reinitialiser();
  const vocal = salonVocalAvec(["USER1"]);
  const { bot, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocal });
  const { file } = creerVraieFile(salon);
  distube.file = file;
  distube.connexion = { connection: {} };
  const minuterie = enregistrerMinuterie(120000);
  try {
    distube.emit("playSong", file, file.songs[0]);
    membreEntreOuSort(bot, serveur, vocal, { id: "USER1", user: { bot: false } }, false);
    await attendre(() => minuterie.nombre() === 1);
    assert.equal(minuterie.nombre(), 1, "le compte à rebours démarre dès que la personne sort");

    membreEntreOuSort(bot, serveur, vocal, { id: "USER1", user: { bot: false } }, true);
    assert.equal(minuterie.nombre(), 0, "le compte à rebours est annulé dès qu'une personne revient");
    assert.ok(distube.connexion, "le bot reste dans le salon");
    assert.equal(file.stopped, false, "la musique continue");
    assert.equal(annonceDeDepart(salon), undefined, "aucune annonce de départ");
  } finally {
    minuterie.restaurer();
  }
});

test("bot seul dès la lecture, musique en pause : le compte à rebours démarre et le bot quitte au bout de 2 minutes", async () => {
  reinitialiser();
  const { distube, salon } = nouvelleInstance({ vocalBot: salonVocalAvec([]) });
  const { file, voix } = creerVraieFile(salon);
  distube.file = file;
  distube.connexion = { connection: {} };
  file.paused = true;
  voix.pause();
  const minuterie = enregistrerMinuterie(120000);
  const minuterieAnnonce = enregistrerMinuterie(20000);
  try {
    distube.emit("playSong", file, file.songs[0]);
    assert.equal(minuterie.nombre(), 1, "personne dans le salon dès la lecture : le compte à rebours démarre");

    minuterie.declencher();
    await attendre(() => distube.connexion === undefined);
    assert.equal(file.stopped, true, "la file est arrêtée, même en pause");
    assert.ok(voix.appels.includes("stop"), "la voix est coupée");
    assert.ok(annonceDeDepart(salon), "le salon est prévenu avant le départ");
  } finally {
    minuterieAnnonce.restaurer();
    minuterie.restaurer();
  }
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

test("-playlist setting : le panneau part en message privé ; un autre membre ne peut pas s'en servir ; l'auteur retire une musique", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Deuxieme", "FAVDEUX0002");
  ajouterFavori(SERVEUR_ID, "AUTRE", "Pas la mienne", "FAVAUTRE004");
  const { gestionnaireMessage, gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const message = creerMessageUtilisateur(salon, serveur, "-playlist setting", vocalA);
  const prives = [];
  message.author.send = async (contenu) => { prives.push(contenu); return { id: "PRIVE1" }; };
  await gestionnaireMessage(message);
  assert.equal(message.supprime, true, "la commande est effacée");
  assert.equal(distube.appels.length, 0, "le panneau ne lance aucune musique");
  assert.equal(lireAppels().length, 0, "« setting » n'est pas une recherche");
  assert.equal(salon.envois.length, 0, "rien ne s'affiche dans le salon : le panneau reste privé");
  assert.equal(prives.length, 1, "le panneau part en message privé à son auteur");
  const publie = prives[0];
  const description = publie.embeds[0].toJSON().description;
  assert.ok(description.includes("Premiere") && description.includes("Deuxieme"), description);
  assert.ok(!description.includes("Pas la mienne"), "les favoris des autres ne sont pas montrés");
  const menu = publie.components[0].toJSON().components[0];
  assert.equal(menu.options.length, 2);
  const reponses = [];
  // En message privé, l'interaction n'a pas de serveur : seuls la personne et le panneau comptent.
  const clicAutre = {
    ...interactionBouton(menu.custom_id, null, null, null),
    user: { id: "AUTRE" },
    values: ["FAVPREM0001"],
    reply: async (contenu) => { reponses.push(contenu); },
  };
  await gestionnaireInteraction(clicAutre);
  assert.match(reponses[0].content, /autre personne/);
  assert.equal(favoris.filter((f) => f.userId === MEMBRE_ID).length, 2, "rien n'est retiré");
  // L'auteur retire « Premiere » par le même menu : seule cette musique part, les favoris des autres restent.
  const misAJour = [];
  const clicAuteur = {
    ...interactionBouton(menu.custom_id, null, null, null),
    isButton: () => false,
    user: { id: MEMBRE_ID },
    client: { guilds: { cache: new Map([[SERVEUR_ID, { name: "Serveur test" }]]) } },
    values: ["FAVPREM0001"],
    update: async (contenu) => { misAJour.push(contenu); },
  };
  await gestionnaireInteraction(clicAuteur);
  assert.deepStrictEqual(favoris.filter((f) => f.userId === MEMBRE_ID).map((f) => f.songKey), ["FAVDEUX0002"]);
  assert.equal(favoris.filter((f) => f.userId === "AUTRE").length, 1, "les favoris des autres restent");
  assert.equal(misAJour[0].embeds[0].toJSON().footer.text, "Page 1/1 · 1 favori");
  assert.match(misAJour[0].embeds[0].toJSON().title, /Serveur test/, "le titre dit de quel serveur il s'agit");
});

test("-playlist setting : messages privés fermés, le salon est prévenu sans rien montrer des favoris", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const message = creerMessageUtilisateur(salon, serveur, "-playlist setting", vocalA);
  message.author.send = async () => { throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 }); };
  await gestionnaireMessage(message);
  assert.equal(message.supprime, true, "la commande est effacée");
  assert.equal(salon.envois.length, 1, "une seule notice, dans le salon");
  const notice = salon.envois[0].contenu.embeds[0].toJSON().description;
  assert.match(notice, /messages privés/, notice);
  assert.ok(!notice.includes("Premiere"), "aucun favori n'est montré dans le salon");
});

test("salon de musique : seul le salon configuré accepte les demandes ; ailleurs, « -playlist setting » ne fait rien", async () => {
  reinitialiser();
  configurations.set(SERVEUR_ID, { musiqueChannelID: "SALON-AUTRE" });
  invaliderSalonMusique(SERVEUR_ID);
  const { gestionnaireMessage, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const ailleurs = creerMessageUtilisateur(salon, serveur, "-playlist setting", vocalA);
  await gestionnaireMessage(ailleurs);
  assert.strictEqual(salon.envois.length, 0, "ce salon n'est pas le salon configuré : rien n'est posté");
  assert.strictEqual(ailleurs.supprime, false, "le message n'est pas touché");
  const configure = creerSalon(serveur, "SALON-AUTRE");
  const dansConfigure = creerMessageUtilisateur(configure, serveur, "-playlist setting", vocalA);
  const prives = [];
  dansConfigure.author.send = async (contenu) => { prives.push(contenu); };
  await gestionnaireMessage(dansConfigure);
  assert.equal(prives.length, 1, "dans le salon configuré, le panneau part en message privé");
  assert.strictEqual(configure.envois.length, 0, "rien ne s'affiche dans le salon configuré");
});

test("« Envoyer » : l'embed part dans le salon configuré, et l'ancien, dans un autre salon, est retiré", async () => {
  reinitialiser();
  const { salon, serveur } = nouvelleInstance({ vocalBot: null });
  assert.strictEqual(await installerEmbedMusique(salon), true, "posé dans le salon de musique");
  assert.strictEqual(salon.envois.length, 1);
  configurations.set(SERVEUR_ID, { musiqueChannelID: "SALON-NOUVEAU" });
  invaliderSalonMusique(SERVEUR_ID);
  const nouveau = creerSalon(serveur, "SALON-NOUVEAU");
  assert.strictEqual(await installerEmbedMusique(nouveau), true, "posé dans le nouveau salon");
  assert.strictEqual(salon.envois[0].supprime, true, "l'ancien embed est retiré");
  assert.strictEqual(nouveau.envois.length, 1, "un seul embed, dans le nouveau salon");
  assert.strictEqual(documents.get(SERVEUR_ID).channelId, "SALON-NOUVEAU");
  assert.strictEqual(documents.get(SERVEUR_ID).messageId, nouveau.envois[0].id);
});

test("« Envoyer » répété : l'embed du salon est mis à jour, pas reposté", async () => {
  reinitialiser();
  const { salon, serveur } = nouvelleInstance({ vocalBot: null });
  await installerEmbedMusique(salon);
  await installerEmbedMusique(salon);
  assert.strictEqual(salon.envois.length, 1, "un seul embed dans le salon");
  assert.strictEqual(salon.envois[0].contenu.embeds[0].toJSON().title, construireEmbedBase(serveur).toJSON().title);
});

test("message vide : effacé sans recherche", async () => {
  reinitialiser();
  const { gestionnaireMessage, salon, serveur } = nouvelleInstance();
  const message = creerMessageUtilisateur(salon, serveur, "   ", vocalA);
  await gestionnaireMessage(message);
  assert.equal(message.supprime, true);
  assert.equal(lireAppels().length, 0);
});

// ❤️ et « -playlist » : favoris de la personne MEMBRE_ID (auteur des messages et cliqueur des boutons).
function ajouterFavori(serveurId, utilisateurId, titre, identifiant) {
  favoris.push({
    serverId: serveurId,
    userId: utilisateurId,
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

const cliqueFavori = (serveur, salon, reponses) => ({
  ...interactionBouton("FAVORI_MUSIC", serveur, salon, vocalA),
  user: { id: MEMBRE_ID },
  deferReply: async () => { },
  editReply: async (contenu) => { reponses.push(contenu.content); },
});

test("❤️ : la musique en cours rejoint les favoris de la personne, puis en sort au clic suivant", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = creerVraieFile(salon).file;
  const reponses = [];
  await gestionnaireInteraction(cliqueFavori(serveur, salon, reponses));
  assert.equal(favoris.length, 1);
  assert.equal(favoris[0].songKey, "CURRENT0001");
  assert.equal(favoris[0].serverId, SERVEUR_ID);
  assert.equal(favoris[0].userId, MEMBRE_ID);
  assert.match(reponses[0], /ajoutée à tes favoris/);
  assert.match(reponses[0], /-playlist setting/, "le message du ❤️ dit comment gérer les favoris");
  await gestionnaireInteraction(cliqueFavori(serveur, salon, reponses));
  assert.equal(favoris.length, 0);
  assert.match(reponses[1], /retirée de tes favoris/);
});

test("❤️ sans musique en cours : message clair, rien n'est enregistré", async () => {
  reinitialiser();
  const { gestionnaireInteraction, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const reponses = [];
  await gestionnaireInteraction(cliqueFavori(serveur, salon, reponses));
  assert.match(reponses[0], /n'est en cours de lecture/);
  assert.equal(favoris.length, 0);
});

test("-playlist sans favori : une notice, aucune recherche ni lecture", async () => {
  reinitialiser();
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.equal(lireAppels().length, 0, "« -playlist » est une commande, pas une recherche");
  assert.ok(descriptionDuDernierEnvoi(salon).includes("encore aucune musique"), descriptionDuDernierEnvoi(salon));
  assert.equal(message.supprime, true);
});

test("-playlist : les favoris attendent dans l'embed sans rejoindre le vocal, ▶️ les lance dans l'ordre", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Deuxieme", "FAVDEUX0002");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Troisieme", "FAVTROIS003");
  ajouterFavori(SERVEUR_ID, "AUTRE", "Pas la mienne", "FAVAUTRE004");
  const { gestionnaireMessage, gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  distube.surLecture = (vocal) => { serveur.members.me.voice.channel = vocal; };
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", vocalA);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0, "rien ne démarre sans ▶️");
  assert.equal(distube.connexion, undefined, "le bot ne rejoint pas le salon vocal");
  assert.equal(serveur.members.me.voice.channel, null);
  assert.ok(descriptionDuPanneau(salon).includes("Premiere"), descriptionDuPanneau(salon));
  assert.ok(descriptionDuPanneau(salon).includes("Troisieme"), descriptionDuPanneau(salon));
  assert.ok(!descriptionDuPanneau(salon).includes("Pas la mienne"), "les favoris des autres ne sont pas repris");
  assert.equal(libelleBoutonPanneau(salon), "▶️");
  assert.ok(descriptionDuDernierEnvoi(salon).includes("Appuie sur ▶️"), descriptionDuDernierEnvoi(salon));
  assert.equal(message.supprime, true);
  await gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  assert.deepEqual(distube.appels.map((a) => a.chanson.url), [
    "https://www.youtube.com/watch?v=FAVPREM0001",
    "https://www.youtube.com/watch?v=FAVDEUX0002",
    "https://www.youtube.com/watch?v=FAVTROIS003",
  ]);
  assert.ok(distube.appels.every((a) => a.vocal === vocalA), "le bot rejoint le salon de la personne qui appuie sur ▶️");
});

test("-playlist melange : toutes les musiques attendent dans un ordre mélangé, puis ▶️ les lance", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Deuxieme", "FAVDEUX0002");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Troisieme", "FAVTROIS003");
  const { gestionnaireMessage, gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  distube.surLecture = (vocal) => { serveur.members.me.voice.channel = vocal; };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist melange", vocalA));
  assert.equal(distube.appels.length, 0, "rien ne démarre sans ▶️");
  assert.ok(descriptionDuDernierEnvoi(salon).includes("ordre mélangé"), descriptionDuDernierEnvoi(salon));
  await gestionnaireInteraction(interactionBouton("PLAY_PAUSE_TOGGLE", serveur, salon, vocalA));
  assert.deepEqual(distube.appels.map((a) => a.chanson.url).sort(), [
    "https://www.youtube.com/watch?v=FAVDEUX0002",
    "https://www.youtube.com/watch?v=FAVPREM0001",
    "https://www.youtube.com/watch?v=FAVTROIS003",
  ]);
});

test("-playlist avec une file en cours dans le même salon : les favoris s'ajoutent à la suite", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Deuxieme", "FAVDEUX0002");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist", vocalA));
  assert.equal(distube.appels.length, 2);
  assert.ok(distube.appels.every((a) => a.vocal === vocalA));
  assert.ok(descriptionDuDernierEnvoi(salon).includes("ajoutée(s) à la file"), descriptionDuDernierEnvoi(salon));
});

test("-playlist depuis un autre salon vocal que la file : demande refusée (🔒)", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.file = { songs: [{}], textChannel: salon, playing: true, paused: false, previousSongs: [] };
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", vocalB);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.deepEqual(message.reactions, ["🔒"]);
});

test("-playlist sans être dans un salon vocal : les favoris attendent dans l'embed, aucune demande de vocal", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const message = creerMessageUtilisateur(salon, serveur, "-playlist", null);
  await gestionnaireMessage(message);
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuPanneau(salon).includes("Premiere"), descriptionDuPanneau(salon));
  assert.ok(!descriptionDuDernierEnvoi(salon).includes("salon vocal"), descriptionDuDernierEnvoi(salon));
  assert.equal(message.supprime, true);
});

test("-playlist dans un autre salon que le salon musique : ignorée, sans réaction ni effacement", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  const autreSalon = { id: "999000000000000001", guild: serveur };
  const message = creerMessageUtilisateur(autreSalon, serveur, "-playlist", vocalA);
  await gestionnaireMessage(message);
  assert.deepEqual(message.reactions, []);
  assert.equal(message.supprime, false);
  assert.equal(distube.appels.length, 0);
  assert.equal(lireAppels().length, 0);
  assert.equal(salon.envois.length, 0, "l'embed du salon musique n'est pas touché");
});

test("-playlist avec une option inconnue : l'aide est affichée, rien n'est lancé", async () => {
  reinitialiser();
  ajouterFavori(SERVEUR_ID, MEMBRE_ID, "Premiere", "FAVPREM0001");
  const { gestionnaireMessage, distube, salon, serveur } = nouvelleInstance({ vocalBot: null });
  await gestionnaireMessage(creerMessageUtilisateur(salon, serveur, "-playlist bizarre", vocalA));
  assert.equal(distube.appels.length, 0);
  assert.ok(descriptionDuDernierEnvoi(salon).includes("possibles"), descriptionDuDernierEnvoi(salon));
});

test("la barre de contrôle propose ❤️ à la place de 📜 : les paroles ne sont plus proposées", async () => {
  reinitialiser();
  const { distube, salon } = nouvelleInstance({ vocalBot: vocalA });
  const { file } = creerVraieFile(salon);
  distube.file = file;
  distube.emit("playSong", file, file.songs[0]);
  await attendre(() => salon.envois.length > 0);
  const boutons = salon.envois[salon.envois.length - 1].contenu.components[0].components.map((b) => b.data.custom_id);
  assert.deepEqual(boutons, ["PLAY_PAUSE_TOGGLE", "NEXT_MUSIC", "STOP_MUSIC", "AUTODJ_TOGGLE", "FAVORI_MUSIC"]);
});

test("embed de base : la fin de la file republie l'embed de démarrage (titre, texte, miniature, bouton)", async () => {
  reinitialiser();
  const { distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  distube.emit("empty", { textChannel: salon });
  await attendre(() => salon.envois.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 100)); // la mise à jour de l'embed puis la déconnexion sont enchaînées
  const panneau = dernierPanneau(salon);
  assert.deepEqual(panneau.embeds[0].toJSON(), construireEmbedBase(serveur).toJSON());
  assert.deepEqual(panneau.components[0].toJSON(), ligneBaseLecture().toJSON());
  assert.ok(!panneau.embeds[0].toJSON().description.includes("-playlist"), "l'embed de base reste celui d'avant : aucune ligne sur -playlist");
});

test("embed de base : l'arrêt de la musique republie le même embed de démarrage", async () => {
  reinitialiser();
  const { gestionnaireInteraction, distube, salon, serveur } = nouvelleInstance({ vocalBot: vocalA });
  const { file } = creerVraieFile(salon);
  distube.file = file;
  await gestionnaireInteraction(interactionBouton("STOP_MUSIC", serveur, salon, vocalA));
  const panneau = dernierPanneau(salon);
  assert.deepEqual(panneau.embeds[0].toJSON(), construireEmbedBase(serveur).toJSON());
  assert.deepEqual(panneau.components[0].toJSON(), ligneBaseLecture().toJSON());
});

test("démarrage : Events/ready.js reprend l'embed de base partagé, sans recopier son texte", () => {
  // Le démarrage vit dans Events/ready.js, difficile à faire tourner ici : on vérifie qu'il appelle le même embed.
  const source = fs.readFileSync(path.join(RACINE, "Events", "ready.js"), "utf8");
  assert.ok(source.includes("construireEmbedBase(guild)"), "le démarrage doit utiliser construireEmbedBase");
  assert.ok(source.includes("ligneBaseLecture()"), "le démarrage doit utiliser ligneBaseLecture");
  assert.ok(!source.includes("playlist est vide pour le moment"), "le texte de base ne doit plus être recopié dans ready.js");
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
