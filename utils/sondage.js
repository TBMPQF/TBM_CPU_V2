"use strict";
// Sondages : lecture des réponses, décompte des votes, embed, boutons et fin automatique (résultat annoncé dans le salon).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const Sondage = require("../models/sondage");
const { enGras } = require("./typographie");

const OPTIONS_MIN = 2;
const OPTIONS_MAX = 5;
const OPTION_LONGUEUR_MAX = 80;
const COULEUR = "#b3c7ff";
const LIMITE_SONDAGES_ECHUS = 20;
const LARGEUR_BARRE = 10;

const horodatage = (date, style) => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
// Accord du nom avec le nombre de votes : « 1 vote », « 0 vote », « 2 votes ».
const accorder = (n, singulier, multiple) => (n <= 1 ? singulier : multiple);

// Les réponses sont lues une par ligne : 2 à 5 réponses, non vides, 80 caractères au plus, sans doublon (sans tenir compte de la casse).
function lireOptions(texte) {
  const lignes = String(texte ?? "").split(/\r?\n/).map((ligne) => ligne.trim()).filter(Boolean);
  if (lignes.length < OPTIONS_MIN || lignes.length > OPTIONS_MAX) return null;
  if (lignes.some((ligne) => ligne.length > OPTION_LONGUEUR_MAX)) return null;
  if (new Set(lignes.map((ligne) => ligne.toLowerCase())).size !== lignes.length) return null;
  return lignes;
}

// Décompte par réponse. Un vote hors de la liste est ignoré. enTete liste les réponses à égalité au sommet (vide sans vote).
function decompterVotes(sondage) {
  const compte = sondage.options.map(() => 0);
  for (const choix of sondage.votes.values()) {
    if (Number.isInteger(choix) && choix >= 0 && choix < compte.length) compte[choix] += 1;
  }
  const total = compte.reduce((somme, n) => somme + n, 0);
  const maximum = Math.max(0, ...compte);
  const enTete = maximum > 0 ? compte.map((n, indice) => (n === maximum ? indice : -1)).filter((indice) => indice >= 0) : [];
  return { compte, total, enTete };
}

// Résultat en une phrase, pour l'embed et l'annonce : gagnant, égalité ou aucun vote.
function resumeResultat(sondage) {
  const { compte, enTete } = decompterVotes(sondage);
  if (enTete.length === 0) return "aucun vote";
  if (enTete.length === 1) {
    const gagnant = enTete[0];
    return `**${sondage.options[gagnant]}** (${compte[gagnant]} ${accorder(compte[gagnant], "vote", "votes")})`;
  }
  return `égalité entre ${enTete.map((indice) => `**${sondage.options[indice]}**`).join(" et ")}`;
}

const barre = (pourcent) => {
  const pleins = Math.round((pourcent * LARGEUR_BARRE) / 100);
  return "█".repeat(pleins) + "░".repeat(LARGEUR_BARRE - pleins);
};

// Embed du sondage : une ligne par réponse avec sa barre, son décompte et son pourcentage.
function embedSondage(sondage) {
  const { compte, total, enTete } = decompterVotes(sondage);
  const embed = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle(`${sondage.termine ? "🏁" : "📊"}丨${enGras(sondage.termine ? "Sondage terminé" : "Sondage")}`)
    .setDescription(
      `**${sondage.question}**\n\n${
        sondage.termine ? "Le sondage est clos." : "Clique sur une réponse pour voter. Tu peux changer ton vote tant que le sondage est ouvert."
      }`
    );

  sondage.options.forEach((option, indice) => {
    const pourcent = total ? Math.round((100 * compte[indice]) / total) : 0;
    const marque = sondage.termine && enTete.includes(indice) ? " 🏆" : "";
    embed.addFields({
      name: `${indice + 1}. ${option}${marque}`,
      value: `${barre(pourcent)} ${compte[indice]} ${accorder(compte[indice], "vote", "votes")} (${pourcent} %)`,
    });
  });

  embed.addFields(
    { name: "Votants", value: String(sondage.votes.size), inline: true },
    { name: "Fin", value: `${horodatage(sondage.finAt, "f")} (${horodatage(sondage.finAt, "R")})`, inline: true }
  );
  if (sondage.termine) embed.addFields({ name: "Résultat", value: resumeResultat(sondage) });
  return embed;
}

// Une rangée de boutons, un par réponse ; à la fin, tous sont désactivés.
function composantsSondage(sondage) {
  const rangee = new ActionRowBuilder().addComponents(
    sondage.options.map((option, indice) =>
      new ButtonBuilder()
        .setCustomId(`SONDAGE_VOTER_${indice}`)
        .setLabel(option.slice(0, OPTION_LONGUEUR_MAX))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(Boolean(sondage.termine))
    )
  );
  return [rangee];
}

async function trouverSalon(bot, identifiant) {
  return bot.channels.cache.get(identifiant) ?? bot.channels.fetch(identifiant).catch(() => null);
}

async function annoncerResultat(bot, sondage) {
  const salon = await trouverSalon(bot, sondage.channelId);
  if (!salon) return;

  const message = await salon.messages.fetch(sondage.messageId).catch(() => null);
  if (message) {
    await message.edit({ embeds: [embedSondage(sondage)], components: composantsSondage(sondage) }).catch(() => null);
  }
  await salon.send({ content: `📊丨${enGras("Résultat")} du sondage « ${sondage.question} » : ${resumeResultat(sondage)}.` });
}

// Sondages arrivés à leur fin : la clôture est atomique, donc un seul passage annonce le résultat.
async function terminerSondagesEchus(bot, maintenant = Date.now()) {
  const echus = await Sondage.find({ termine: false, finAt: { $lte: new Date(maintenant) } }).limit(LIMITE_SONDAGES_ECHUS);

  for (const sondage of echus) {
    const cloture = await Sondage.findOneAndUpdate({ _id: sondage._id, termine: false }, { $set: { termine: true } }, { returnDocument: 'after' });
    if (!cloture) continue;
    await annoncerResultat(bot, cloture).catch((erreur) => console.error("[SONDAGE] Annonce impossible :", erreur?.message ?? erreur));
  }
}

module.exports = {
  OPTIONS_MAX,
  lireOptions,
  decompterVotes,
  resumeResultat,
  embedSondage,
  composantsSondage,
  terminerSondagesEchus,
};
