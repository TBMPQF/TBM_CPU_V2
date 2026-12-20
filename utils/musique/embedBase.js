// Embed de base du salon musique : le même au démarrage, quand la playlist est vide et après l'arrêt de la musique.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { DEFAULT_THUMB } = require("./titres");

const TEXTE_BASE = "**丨𝐋a playlist est vide pour le moment丨**\n\n**Écrit** dans le chat le nom de ta __musique préférée__ pour l'ajouter dans la playlist.\n𝐔ne fois la playlist crée, n'oublie pas d'être dans le même salon que le BOT pour intéragir avec les différents boutons. (:\nℹ️丨Tape `-playlist` dans ce salon pour ajouter **tes favoris** ❤️ à la file, ou `-playlist melange` pour un ordre mélangé.";

// Embed de base, pour un serveur donné (son nom et son icône).
function construireEmbedBase(guild) {
  const icone = guild.iconURL();
  const pied = { text: `𝐂ordialement, l'équipe ${guild.name}` };
  return new EmbedBuilder()
    .setColor("Purple")
    .setTitle("――――――――∈ `MUSIQUES` ∋――――――――")
    .setThumbnail(DEFAULT_THUMB)
    .setDescription(TEXTE_BASE)
    .setFooter(icone ? { ...pied, iconURL: icone } : pied);
}

// Le bouton ▶️ de l'embed de base : il fait rejoindre le salon et lance les musiques en attente.
function ligneBaseLecture() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("PLAY_PAUSE_TOGGLE").setLabel("▶️").setStyle(ButtonStyle.Success)
  );
}

module.exports = { TEXTE_BASE, construireEmbedBase, ligneBaseLecture };
