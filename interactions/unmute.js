// Unmute depuis le message des logs : la raison se saisit dans une fenêtre (et non plus dans le salon), puis part dans le journal.
const { ActionRowBuilder, EmbedBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const Warning = require("../models/warns");
const ServerConfig = require("../models/serverConfig");
const { unmuteRequests } = require("../models/shared");
const { NOM_ROLE_MUTED } = require("../utils/mutes");
const { journalActif } = require("../utils/journal");

// L'identifiant de la fenêtre porte le membre et le message des logs : la soumission sait donc quoi traiter.
const PREFIXE_UNMUTE = "UNMUTE_RAISON_";
const CHAMP_RAISON = "UNMUTE_RAISON_CHAMP";
const IDENTIFIANT_DISCORD = /^\d{17,20}$/;

async function ouvrirRaisonUnmute(interaction) {
  const memberId = unmuteRequests.get(interaction.message.id);
  if (!memberId) {
    return interaction.reply({ content: "Membre non trouvé", flags: MessageFlags.Ephemeral });
  }
  const member = await interaction.guild.members.fetch(memberId).catch(() => null);
  if (!member) {
    return interaction.reply({ content: "Membre non trouvé", flags: MessageFlags.Ephemeral });
  }

  const modale = new ModalBuilder()
    .setCustomId(`${PREFIXE_UNMUTE}${memberId}_${interaction.message.id}`)
    .setTitle("Unmute")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId(CHAMP_RAISON)
          .setLabel(`Raison de l'unmute de ${member.user.username}`.slice(0, 45))
          .setStyle(TextInputStyle.Paragraph)
          .setMinLength(1)
          .setMaxLength(300)
          .setRequired(true)
      )
    );
  return interaction.showModal(modale);
}

async function unmuteAvecRaison(interaction) {
  const [, , memberId, messageId] = interaction.customId.split("_");
  if (!IDENTIFIANT_DISCORD.test(memberId ?? "") || !IDENTIFIANT_DISCORD.test(messageId ?? "")) {
    return interaction.reply({ content: "Membre non trouvé", flags: MessageFlags.Ephemeral });
  }
  const raison = interaction.fields.getTextInputValue(CHAMP_RAISON).trim();
  const member = await interaction.guild.members.fetch(memberId).catch(() => null);
  if (!member) {
    return interaction.reply({ content: "Membre non trouvé", flags: MessageFlags.Ephemeral });
  }

  const muteRole = interaction.guild.roles.cache.find((role) => role.name === NOM_ROLE_MUTED);
  if (muteRole) {
    await member.roles.remove(muteRole).catch(console.error);
    const roleStillInUse = interaction.guild.members.cache.some((m) => m.roles.cache.has(muteRole.id));
    if (!roleStillInUse) {
      await muteRole.delete().catch(console.error);
    }
  }

  await Warning.deleteOne({ userId: member.id, guildId: interaction.guild.id });

  const logEmbed = new EmbedBuilder()
    .setAuthor({
      name: interaction.user.username,
      iconURL: interaction.user.displayAvatarURL({ dynamic: true }),
    })
    .setTitle(`丨𝐕ient d'unmute ***${member.user.tag}***.`)
    .setDescription(`𝐏our la raison suivante : \`${raison}.\``)
    .setColor("Green")
    .setTimestamp();

  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (serverConfig && serverConfig.logChannelID && journalActif(serverConfig, "demutes")) {
    const logChannel = interaction.guild.channels.cache.get(serverConfig.logChannelID);
    if (logChannel) {
      await logChannel.send({ embeds: [logEmbed] }).catch(console.error);
    }
  }

  // Le message des logs perd son bouton : l'unmute y est fait.
  const messageOriginal = await interaction.channel?.messages.fetch(messageId).catch(() => null);
  if (messageOriginal) {
    await messageOriginal.edit({ embeds: [messageOriginal.embeds[0]], components: [] }).catch(console.error);
  }

  return interaction.reply({
    content: `🤘丨𝐋'unmute de **${member.user.tag}** est fait.`,
    flags: MessageFlags.Ephemeral,
  });
}

module.exports = { ouvrirRaisonUnmute, unmuteAvecRaison, PREFIXE_UNMUTE };
