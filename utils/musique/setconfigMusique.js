// « Musique » dans /setconfig : le salon des demandes de musique, réglé et envoyé comme les autres intégrations.
// Le salon est lu par utils/musique/salonMusique.js ; l'embed est posté par music.js (bouton « Envoyer »).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} = require("discord.js");
const { journaliserErreur } = require("../erreurs");
const ServerConfig = require("../../models/serverConfig");
const { updateConfigEmbed } = require("../updateconfigEmbed");
const { buildBaseSelectMenuRow } = require("../menuSetconfig");
const { invaliderSalonMusique, installerEmbedMusique } = require("./salonMusique");

function construireBoutonsMusique(hasSalon) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("MUSIQUE_PUSH")
      .setEmoji("✔️")
      .setLabel("𝐄nvoyer")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!hasSalon),
    new ButtonBuilder()
      .setCustomId("MUSIQUE_BUTTON")
      .setEmoji(hasSalon ? "📝" : "➕")
      .setLabel(hasSalon ? "𝐌odifier 𝐒alon" : "𝐀jouter 𝐒alon")
      .setStyle(hasSalon ? ButtonStyle.Primary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("MUSIQUE_DESAC")
      .setEmoji("❌")
      .setLabel("𝐑éinitialiser")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!hasSalon)
  );
}

// Écran affiché par /setconfig → « Musique ».
function construireConfigMusique(serverConfig, nomSalonConnu) {
  const hasSalon = Boolean(serverConfig?.musiqueChannelID);
  // Le nom vient de la configuration ; pour un serveur configuré avant son enregistrement, du cache du serveur.
  const nomSalon = serverConfig?.musiqueChannelName ?? nomSalonConnu ?? (hasSalon ? "salon configuré" : "𝐍on défini");
  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration de la 𝐌usique丨`")
    .setDescription(
      `🎵丨**𝐔n salon pour les demandes de musique !**

- **𝐃emandes** : tout message tapé dans ce salon lance une recherche (YouTube, SoundCloud).
- **𝐏laylist** : l'embed de base y est posté ; ▶️ lance la lecture.

📌 **𝐒alon actuel** : \`${nomSalon}\``
    )
    .setColor("#b3c7ff");

  return { embed, boutons: construireBoutonsMusique(hasSalon) };
}

// Bouton « Ajouter / Modifier salon » : propose la liste des salons texte.
async function ouvrirChoixSalonMusique(interaction) {
  const salons = interaction.guild.channels.cache
    .filter((c) => c.type === ChannelType.GuildText)
    .map((c) => ({ label: c.name, value: c.id }))
    .slice(0, 25);
  if (salons.length === 0) return interaction.deferUpdate();

  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const boutons = construireBoutonsMusique(Boolean(serverConfig?.musiqueChannelID));
  boutons.components.forEach((bouton) => bouton.setDisabled(true));

  const selection = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("MUSIQUE_SELECT_CHANNEL")
      .setPlaceholder("丨𝐒électionne le salon de la musique")
      .addOptions(salons)
  );
  return interaction.update({ components: [boutons, selection] });
}

// Salon choisi dans la liste : enregistrement puis retour à l'écran de configuration.
async function enregistrerSalonMusique(interaction) {
  const salon = interaction.guild.channels.cache.get(interaction.values[0]);
  if (!salon) {
    // Salon disparu entre-temps : rien n'est changé, l'écran reprend ce qui est réellement enregistré.
    const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id }).lean();
    const { embed, boutons } = construireConfigMusique(serverConfig);
    return interaction.update({ embeds: [embed], components: [boutons, buildBaseSelectMenuRow("after")] });
  }

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      $set: { musiqueChannelID: salon.id, musiqueChannelName: salon.name },
      // serverName est requis par le modèle : il est renseigné à la création du document.
      $setOnInsert: { serverName: interaction.guild.name },
    },
    { upsert: true }
  );
  invaliderSalonMusique(interaction.guild.id);
  return updateConfigEmbed(interaction, "𝐒alon actuel", salon.name, [construireBoutonsMusique(true), buildBaseSelectMenuRow("after")]);
}

// Bouton « Envoyer » : l'embed de base est posté dans le salon de musique (l'ancien embed, ailleurs, est retiré).
async function envoyerEmbedMusiqueMaintenant(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!serverConfig?.musiqueChannelID) {
    return interaction.reply({
      content: "Aucun salon pour la musique n'est configuré. Utilise `𝐀jouter 𝐒alon` d'abord.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const salon = await interaction.client.channels.fetch(serverConfig.musiqueChannelID).catch(() => null);
  if (!salon) {
    return interaction.editReply({ content: "😵丨Le salon de la musique est introuvable. Reconfigure-le." });
  }

  const pose = await installerEmbedMusique(salon).catch(journaliserErreur("musique : envoi de l'embed depuis /setconfig"));
  if (!pose) {
    return interaction.editReply({ content: "😵丨Je n'ai pas pu poster l'embed dans ce salon. Vérifie mes permissions dans le salon." });
  }
  return interaction.editReply({ content: `🤘丨L'embed de la musique est envoyé dans ${salon}.` });
}

// Bouton « Réinitialiser » : les demandes ne sont plus acceptées tant qu'un salon n'est pas choisi. L'embed déjà posté reste en place.
async function reinitialiserSalonMusique(interaction) {
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { $set: { musiqueChannelID: null, musiqueChannelName: null } }
  );
  invaliderSalonMusique(interaction.guild.id);
  return updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", [construireBoutonsMusique(false), buildBaseSelectMenuRow("after")]);
}

module.exports = {
  construireBoutonsMusique,
  construireConfigMusique,
  ouvrirChoixSalonMusique,
  enregistrerSalonMusique,
  envoyerEmbedMusiqueMaintenant,
  reinitialiserSalonMusique,
};
