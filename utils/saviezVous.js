// « Le saviez-vous » : un fait par jour dans le salon choisi depuis /setconfig.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} = require("discord.js");
const { journaliserErreur } = require("./erreurs");
const ServerConfig = require("../models/serverConfig");
const messagesRandom = require("../models/messageRandom");
const { enGras } = require("./typographie");
const { updateConfigEmbed } = require("./updateconfigEmbed");
const { buildBaseSelectMenuRow } = require("./menuSetconfig");

const unAuHasard = (liste) => liste[Math.floor(Math.random() * liste.length)];

function construireEmbedSaviezVous(guild) {
  const icone = guild.iconURL() ?? undefined;
  return new EmbedBuilder()
    .setColor("#b3c7ff")
    .setTitle(`💡丨${enGras("Le saviez-vous ?")}`)
    .setDescription(enGras(unAuHasard(messagesRandom.saviezVous)))
    .setFooter({ text: `${enGras("Cordialement, l'équipe")} ${guild.name}`, iconURL: icone });
}

// Publie un fait. Le fait précédent est d'abord supprimé, s'il est encore accessible et supprimable, pour ne pas encombrer le salon.
// Il est cherché dans le salon où il a été publié (enregistré avec lui) : il disparaît même si le salon a changé depuis.
async function envoyerSaviezVous(salon, idPrecedent, salonPrecedentID = null) {
  if (idPrecedent) {
    const salonPrecedent = !salonPrecedentID || salonPrecedentID === salon.id
      ? salon
      : await salon.client.channels.fetch(salonPrecedentID).catch(() => null);
    const precedent = await salonPrecedent?.messages?.fetch(idPrecedent).catch(() => null);
    if (precedent?.deletable) await precedent.delete().catch(journaliserErreur("savoir-vous : suppression de l'ancien message"));
  }
  return salon.send({ embeds: [construireEmbedSaviezVous(salon.guild)] });
}

// Enregistre le fait publié avec un simple $set : save() revaliderait tout le document, et les anciens documents
// n'ont pas tous leurs champs requis (serverName). Sans cet enregistrement, le fait suivant ne peut plus supprimer celui-ci.
async function enregistrerDernierSaviezVous(serverID, message, date = new Date()) {
  await ServerConfig.updateOne(
    { serverID },
    { $set: { saviezVousMessageID: message.id, saviezVousMessageChannelID: message.channelId, saviezVousDernierEnvoi: date } }
  );
}

function construireBoutons(hasSalon) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("SAVIEZVOUS_PUSH")
      .setEmoji("✔️")
      .setLabel("𝐄nvoyer")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!hasSalon),
    new ButtonBuilder()
      .setCustomId("SAVIEZVOUS_BUTTON")
      .setEmoji(hasSalon ? "📝" : "➕")
      .setLabel(hasSalon ? "𝐌odifier 𝐒alon" : "𝐀jouter 𝐒alon")
      .setStyle(hasSalon ? ButtonStyle.Primary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("SAVIEZVOUS_DESAC")
      .setEmoji("❌")
      .setLabel("𝐑éinitialiser")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!hasSalon)
  );
}

// Écran affiché par /setconfig → « Saviez-vous ».
function construireConfigSaviezVous(serverConfig, nomSalonConnu) {
  const hasSalon = Boolean(serverConfig?.saviezVousChannelID);
  // Le nom vient de la configuration ; pour un serveur configuré avant son enregistrement, du cache du serveur.
  const nomSalon = serverConfig?.saviezVousChannelName ?? nomSalonConnu ?? (hasSalon ? "salon configuré" : "𝐍on défini");
  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration du 𝐒aviez-vous丨`")
    .setDescription(
      `🧠丨**𝐔n fait insolite chaque jour !**

      - **𝐔n fait par jour ?** 𝐎ui, toutes les 24 h 🌞
      - **𝐔n fait tiré au hasard ?** 𝐏our que ça ne se répète pas trop 🎲

      📌 **𝐒alon actuel** : \`${nomSalon}\``
    )
    .setColor("#b3c7ff");

  return { embed, boutons: construireBoutons(hasSalon) };
}

// Bouton « Modifier salon » : propose la liste des salons texte.
async function ouvrirChoixSalonSaviezVous(interaction) {
  const salons = interaction.guild.channels.cache
    .filter((c) => c.type === ChannelType.GuildText)
    .map((c) => ({ label: c.name, value: c.id }))
    .slice(0, 25);
  if (salons.length === 0) return interaction.deferUpdate();

  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const boutons = construireBoutons(Boolean(serverConfig?.saviezVousChannelID));
  boutons.components.forEach((bouton) => bouton.setDisabled(true));

  const selection = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("SAVIEZVOUS_SELECT_CHANNEL")
      .setPlaceholder("丨𝐒électionne le salon du saviez-vous")
      .addOptions(salons)
  );
  return interaction.update({ components: [boutons, selection] });
}

// Salon choisi dans la liste : enregistrement puis retour à l'écran de configuration.
async function enregistrerSalonSaviezVous(interaction) {
  const salon = interaction.guild.channels.cache.get(interaction.values[0]);
  if (!salon) return updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", [construireBoutons(false), buildBaseSelectMenuRow("after")]);

  // serverName est requis par le modèle : il est renseigné à la création du document.
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      $set: { saviezVousChannelID: salon.id, saviezVousChannelName: salon.name },
      $setOnInsert: { serverName: interaction.guild.name },
    },
    { upsert: true }
  );
  return updateConfigEmbed(interaction, "𝐒alon actuel", salon.name, [construireBoutons(true), buildBaseSelectMenuRow("after")]);
}

// Bouton « Envoyer » : publie un fait tout de suite (le compteur des 24 h repart de zéro).
async function envoyerSaviezVousMaintenant(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!serverConfig?.saviezVousChannelID) {
    return interaction.reply({
      content: "Aucun salon pour le 𝐒aviez-vous n'est configuré. Utilise `𝐌odifier 𝐒alon` d'abord.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const salon = await interaction.client.channels.fetch(serverConfig.saviezVousChannelID).catch(() => null);
  if (!salon) {
    return interaction.editReply({ content: "😵丨Le salon du 𝐒aviez-vous est introuvable. Reconfigure-le." });
  }

  const envoye = await envoyerSaviezVous(salon, serverConfig.saviezVousMessageID, serverConfig.saviezVousMessageChannelID);
  await enregistrerDernierSaviezVous(interaction.guild.id, envoye);
  return interaction.editReply({ content: `🤘丨Le fait du jour est envoyé dans ${salon}.` });
}

// Bouton « Réinitialiser » : plus de fait automatique tant qu'un salon n'est pas choisi.
async function reinitialiserSaviezVous(interaction) {
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { $set: { saviezVousChannelID: null, saviezVousChannelName: null, saviezVousMessageID: null, saviezVousMessageChannelID: null } }
  );
  return updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", [construireBoutons(false), buildBaseSelectMenuRow("after")]);
}

module.exports = {
  construireEmbedSaviezVous,
  envoyerSaviezVous,
  enregistrerDernierSaviezVous,
  construireConfigSaviezVous,
  ouvrirChoixSalonSaviezVous,
  enregistrerSalonSaviezVous,
  envoyerSaviezVousMaintenant,
  reinitialiserSaviezVous,
};
