"use strict";
// Journal de modération : les sanctions, les retraits et les événements audités partent dans le salon des logs du serveur.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");

const LIMITE_VALEUR = 1024;

// Coupe un texte trop long et ajoute « … » : un champ d'embed a une taille maximale.
function tronquer(texte, longueur) {
  return texte.length > longueur ? `${texte.slice(0, longueur - 1)}…` : texte;
}

// Embed d'une entrée du journal, signé par la personne concernée (modératrice ou auteure du message).
function embedModeration({ titre, auteur, champs = [], couleur = "Red" }) {
  return new EmbedBuilder()
    .setAuthor({ name: auteur.username, iconURL: auteur.displayAvatarURL({ dynamic: true }) })
    .setTitle(titre.slice(0, 256))
    .addFields(
      champs
        .filter((champ) => champ.value)
        .map((champ) => ({
          name: champ.name,
          value: String(champ.value).slice(0, LIMITE_VALEUR),
          inline: Boolean(champ.inline),
        }))
    )
    .setColor(couleur)
    .setTimestamp();
}

// Envoie l'embed dans le salon des logs. Renvoie false si le salon n'est pas configuré ou introuvable, sans lever d'erreur.
async function envoyerJournal(guild, embed) {
  try {
    const configuration = await ServerConfig.findOne({ serverID: guild.id });
    if (!configuration?.logChannelID) return false;
    const salon = guild.channels.cache.get(configuration.logChannelID);
    if (!salon) return false;
    await salon.send({ embeds: [embed] });
    return true;
  } catch (erreur) {
    console.error("[JOURNAL] Envoi impossible :", erreur?.message ?? erreur);
    return false;
  }
}

module.exports = { embedModeration, envoyerJournal, tronquer };
