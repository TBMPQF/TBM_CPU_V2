"use strict";
// Fil « boutique » du salon des logs : chaque achat réussi y est signalé, avec les statistiques du membre
// au moment de la transaction. Le fil est retrouvé par son nom (actif ou archivé), ou créé, puis désarchivé avant l'envoi.
// Le journal ne lève jamais d'erreur : l'achat est déjà appliqué quand il s'écrit.
const { journaliserErreur } = require("./erreurs");
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const User = require("../models/experience");
const { enGras } = require("./typographie");
const { formaterFalconix } = require("./boutiqueCatalogue");
const { journalActif } = require("./journal");
const { carriereDerivee } = require("./niveaux");

const NOM_FIL = "boutique";
const AUTO_ARCHIVAGE_MINUTES = 10080; // une semaine d'inactivité avant archivage du fil
const COULEUR = "Gold"; // même famille de couleur que les logs du Daily

// Nombre avec séparateurs de milliers, écrit comme dans les logs du Daily.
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
  fileFil = tache.catch(() => {}); // Chaîne de file : garde la file vivante ; l'erreur reste à celui qui attend le résultat.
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

// Embed d'un achat, sur le modèle des logs du Daily : auteur avec son avatar, phrase d'action en titre,
// détail de l'achat, puis les statistiques regroupées dans une seule rubrique.
// profil : le profil juste après le débit ; soldeAvant : le solde juste avant le débit.
function construireEmbedAchat({ membre, article, profil, soldeAvant, bilan, classement }) {
  const emoji = article.emoji ? `${article.emoji} ` : "";
  const rang = classement ? `#${classement}` : "—";
  return new EmbedBuilder()
    .setColor(COULEUR)
    .setAuthor({ name: membre.username, iconURL: membre.displayAvatarURL({ dynamic: true }) })
    .setTitle(`丨${enGras("Vient d'acheter à la boutique. 🛒")}`)
    .setDescription(
      [
        `${emoji}**${article.nom}** · \`${formaterFalconix(article.prix)} Falconix\``,
        `Solde : \`${formaterFalconix(soldeAvant)} → ${formaterFalconix(profil.falconix)} Falconix\``,
        bilan,
      ].join("\n")
    )
    .addFields({
      name: "📊 Statistiques à l'achat",
      value: [
        `Niveau \`${nombre(profil.level)}\` · Prestige \`${nombre(profil.prestige)}\` · Classement \`${rang}\``,
        `XP \`${nombre(profil.xp)}\` · XP carrière \`${nombre(carriereDerivee(profil))}\` · Messages \`${nombre(profil.messageCount)}\``,
        `Vocal \`${formaterVocal(profil.voiceTime)}\` · Série \`${nombre(profil.consecutiveDaily)}\` · Record \`${nombre(profil.maxDaily)}\` · Jetons \`${nombre(profil.jetonsRattrapage)}\``,
      ].join("\n"),
    })
    .setTimestamp();
}

// Signale un achat réussi dans le fil « boutique » du salon des logs. Renvoie false si rien n'a été publié.
// Ne lève jamais d'erreur : l'achat est déjà appliqué, et le journal ne doit ni le retarder ni le faire échouer.
async function journaliserAchat({ guild, membre, article, profil, soldeAvant, bilan }) {
  try {
    const configuration = await ServerConfig.findOne({ serverID: guild.id });
    if (!configuration?.logChannelID || !journalActif(configuration, "boutique")) return false;
    const salon = guild.channels.cache.get(configuration.logChannelID);
    if (!salon) return false;

    const classement = await classementDuMembre(profil).catch(() => null);
    const embed = construireEmbedAchat({ membre, article, profil, soldeAvant, bilan, classement });
    const fil = await assurerFilBoutique(salon);
    if (fil.archived) await fil.setArchived(false).catch(journaliserErreur("journal boutique : désarchivage du fil")); // désarchivé pour que l'achat s'affiche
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
