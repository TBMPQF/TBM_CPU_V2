"use strict";
// Fil des ajustements Falconix dans le salon des logs : chaque ajout ou retrait fait par un administrateur dans /setconfig
// y est signalé, avec le solde avant et après. Le journal ne lève jamais d'erreur : l'ajustement est déjà appliqué quand il s'écrit.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { enGras } = require("./typographie");
const { formaterFalconix } = require("./boutiqueCatalogue");
const { journalActif } = require("./journal");

const COULEUR = "#c9a227"; // même couleur que la boutique

// sens : "ajouter" ou "retirer". soldeAvant et soldeApres : le solde du membre avant et après l'ajustement.
async function journaliserAjustementFalconix({ guild, administrateur, membreID, sens, montant, soldeAvant, soldeApres }) {
  try {
    const configuration = await ServerConfig.findOne({ serverID: guild.id });
    if (!configuration?.logChannelID || !journalActif(configuration, "falconixAdmin")) return false;
    const salon = guild.channels.cache.get(configuration.logChannelID);
    if (!salon) return false;

    const ajout = sens === "ajouter";
    const embed = new EmbedBuilder()
      .setColor(COULEUR)
      .setAuthor({ name: administrateur.username, iconURL: administrateur.displayAvatarURL({ dynamic: true }) })
      .setTitle(`丨${enGras(ajout ? "Falconix ajoutés par un administrateur 🪙" : "Falconix retirés par un administrateur 🪙")}`)
      .setDescription(
        [
          `${ajout ? "➕" : "➖"} **\`${formaterFalconix(montant)} Falconix\`** ${ajout ? "ajoutés à" : "retirés à"} <@${membreID}>`,
          `Solde : \`${formaterFalconix(soldeAvant)} → ${formaterFalconix(soldeApres)} Falconix\``,
        ].join("\n")
      )
      .setTimestamp();
    await salon.send({ embeds: [embed] });
    return true;
  } catch (erreur) {
    console.error("[FALCONIX] Journal impossible :", erreur?.message ?? erreur);
    return false;
  }
}

module.exports = { journaliserAjustementFalconix };
