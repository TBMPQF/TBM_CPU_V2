// Salon de la musique, serveur par serveur (/setconfig, section Musique) : là où les demandes sont acceptées
// et où l'embed de base est posté. Lu une fois par serveur puis gardé en mémoire : le salon est vérifié à chaque message.
const Music = require("../../models/music");
const ServerConfig = require("../../models/serverConfig");

const salonParServeur = new Map(); // serverID -> identifiant du salon, ou null
const versionParServeur = new Map(); // serverID -> compteur, augmenté à chaque changement du salon

async function lireSalonMusique(serverID) {
  if (salonParServeur.has(serverID)) return salonParServeur.get(serverID);
  const version = versionParServeur.get(serverID) ?? 0;
  const config = await ServerConfig.findOne({ serverID }).lean();
  const salon = config?.musiqueChannelID || null;
  // Si le salon a changé pendant la lecture, la valeur lue est rendue mais pas gardée : elle serait déjà périmée.
  if ((versionParServeur.get(serverID) ?? 0) === version) salonParServeur.set(serverID, salon);
  return salon;
}

// À appeler dès que le salon change (choix, réinitialisation, migration).
function invaliderSalonMusique(serverID) {
  salonParServeur.delete(serverID);
  versionParServeur.set(serverID, (versionParServeur.get(serverID) ?? 0) + 1);
}

// Pose de l'embed : fournie par music.js, qui garde la file des mises à jour et l'emplacement courant de l'embed.
let installerEmbed = null;
function enregistrerInstallationEmbed(fonction) {
  installerEmbed = fonction;
}

async function installerEmbedMusique(salon) {
  if (!installerEmbed) throw new Error("la musique n'est pas encore démarrée");
  return installerEmbed(salon);
}

// Les serveurs dont l'embed de musique existait déjà gardent leur salon : rien ne change pour eux après la mise à jour.
async function migrerSalonMusique(bot) {
  const existants = await Music.find({ channelId: { $nin: [null, ""] } }).lean();
  for (const ancien of existants) {
    const serverID = ancien.serverId;
    const config = await ServerConfig.findOne({ serverID }).lean();
    // Champ déjà présent, même vide : /setconfig a tranché (« Réinitialiser » reste effectif au redémarrage).
    if (config && "musiqueChannelID" in config) continue;
    const salon = bot.channels.cache.get(ancien.channelId);
    await ServerConfig.findOneAndUpdate(
      { serverID },
      {
        $set: { musiqueChannelID: ancien.channelId, musiqueChannelName: salon?.name ?? null },
        // serverName est requis par le modèle : il n'est renseigné qu'à la création du document.
        $setOnInsert: { serverName: bot.guilds.cache.get(serverID)?.name ?? "Serveur" },
      },
      { upsert: true }
    );
    invaliderSalonMusique(serverID);
  }
}

module.exports = {
  lireSalonMusique,
  invaliderSalonMusique,
  enregistrerInstallationEmbed,
  installerEmbedMusique,
  migrerSalonMusique,
};
