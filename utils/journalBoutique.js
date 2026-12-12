"use strict";
// Fil « boutique » du salon des logs : chaque achat réussi y est signalé, avec les statistiques du membre
// au moment de la transaction. Le fil est retrouvé par son nom (actif ou archivé), ou créé, puis désarchivé avant l'envoi.
// Le journal ne lève jamais d'erreur : l'achat est déjà appliqué quand il s'écrit.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const User = require("../models/experience");
const { enGras } = require("./typographie");
const { formaterFalconix, libelleType } = require("./boutiqueCatalogue");

const NOM_FIL = "boutique";
const AUTO_ARCHIVAGE_MINUTES = 10080; // une semaine d'inactivité avant archivage du fil
const COULEUR = "#c9a227"; // même couleur que la vitrine

// Nombre avec séparateurs de milliers, lu comme dans la vitrine.
const nombre = (valeur) => (Number(valeur) || 0).toLocaleString("fr-FR");

// Temps passé en vocal, à partir de secondes : « 3h 12m », comme /rank.
function formaterVocal(secondes) {
  const total = Math.max(0, Math.floor(Number(secondes) || 0));
  const jours = Math.floor(total / 86400);
  const heures = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const reste = total % 60;
  const morceaux = [];
  if (jours) morceaux.push(`${jours}j`);
  if (heures) morceaux.push(`${heures}h`);
  if (minutes) morceaux.push(`${minutes}m`);
  if (reste) morceaux.push(`${reste}s`);
  return morceaux.length ? morceaux.join(" ") : "0s";
}

// Retrouve le fil « boutique » du salon, actif ou archivé. Une erreur de lecture remonte : sans liste fiable, on ne crée rien.
async function trouverFilBoutique(salon) {
  const actifs = await salon.threads.fetchActive();
  const archives = await salon.threads.fetchArchived();
  const fils = [...(actifs?.threads?.values() ?? []), ...(archives?.threads?.values() ?? [])];
  return fils.find((fil) => fil.name === NOM_FIL) ?? null;
}

// Deux achats simultanés sur un serveur sans fil ne doivent pas créer deux fils :
// la recherche et la création passent l'une après l'autre.
let fileFil = Promise.resolve();

// Renvoie le fil « boutique » du salon, en le créant s'il n'existe pas encore.
function assurerFilBoutique(salon) {
  const tache = fileFil.then(async () => {
    const existant = await trouverFilBoutique(salon);
    if (existant) return existant;
    return salon.threads.create({
      name: NOM_FIL,
      autoArchiveDuration: AUTO_ARCHIVAGE_MINUTES,
      reason: "Fil des achats de la boutique",
    });
  });
  fileFil = tache.catch(() => {});
  return tache;
}

// Place du membre dans /rank : le nombre de membres devant lui (même serveur, prestige puis XP), plus un.
async function classementDuMembre(profil) {
  const prestige = Number(profil.prestige) || 0;
  const xp = Number(profil.xp) || 0;
  const devant = await User.countDocuments({
    serverID: profil.serverID,
    $or: [{ prestige: { $gt: prestige } }, { prestige, xp: { $gt: xp } }],
  });
  return devant + 1;
}

// Embed d'un achat. profil : le profil juste après le débit ; soldeAvant : le solde juste avant le débit.
function construireEmbedAchat({ membre, article, profil, soldeAvant, bilan, classement }) {
  const emoji = article.emoji ? `${article.emoji} ` : "";
  return new EmbedBuilder()
    .setAuthor({ name: membre.username, iconURL: membre.displayAvatarURL({ dynamic: true }) })
    .setTitle(`🛒丨${enGras("Achat à la boutique")}`)
    .setColor(COULEUR)
    .addFields(
      { name: "Article", value: `${emoji}**${article.nom}** · ${libelleType(article.type)}` },
      { name: "Prix", value: `${formaterFalconix(article.prix)} Falconix`, inline: true },
      {
        name: "Solde",
        value: `${formaterFalconix(soldeAvant)} → ${formaterFalconix(profil.falconix)} Falconix`,
        inline: true,
      },
      { name: "Effet", value: bilan },
      { name: "Membre", value: `<@${membre.id}> · \`${membre.id}\`` },
      { name: "Niveau", value: nombre(profil.level), inline: true },
      { name: "Prestige", value: nombre(profil.prestige), inline: true },
      { name: "Classement", value: classement ? `${classement}` : "—", inline: true },
      { name: "XP", value: nombre(profil.xp), inline: true },
      { name: "XP carrière", value: nombre(profil.careerXP), inline: true },
      { name: "Messages", value: nombre(profil.messageCount), inline: true },
      { name: "Vocal", value: formaterVocal(profil.voiceTime), inline: true },
      {
        name: "Série Daily",
        value: `${nombre(profil.consecutiveDaily)} (record : ${nombre(profil.maxDaily)})`,
        inline: true,
      },
      { name: "Jetons de rattrapage", value: nombre(profil.jetonsRattrapage), inline: true }
    )
    .setFooter({ text: "Statistiques prises au moment de l'achat" })
    .setTimestamp();
}

// Signale un achat réussi dans le fil « boutique » du salon des logs. Renvoie false si rien n'a été publié.
// Ne lève jamais d'erreur : l'achat est déjà appliqué, et le journal ne doit ni le retarder ni le faire échouer.
async function journaliserAchat({ guild, membre, article, profil, soldeAvant, bilan }) {
  try {
    const configuration = await ServerConfig.findOne({ serverID: guild.id });
    if (!configuration?.logChannelID) return false;
    const salon = guild.channels.cache.get(configuration.logChannelID);
    if (!salon) return false;

    const classement = await classementDuMembre(profil).catch(() => null);
    const embed = construireEmbedAchat({ membre, article, profil, soldeAvant, bilan, classement });
    const fil = await assurerFilBoutique(salon);
    if (fil.archived) await fil.setArchived(false).catch(() => {}); // désarchivé pour que l'achat s'affiche
    await fil.send({ embeds: [embed] });
    return true;
  } catch (erreur) {
    console.error("[BOUTIQUE] Journal impossible :", erreur?.message ?? erreur);
    return false;
  }
}

module.exports = {
  NOM_FIL,
  assurerFilBoutique,
  construireEmbedAchat,
  formaterVocal,
  journaliserAchat,
};
