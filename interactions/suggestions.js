// Suggestions de la communauté : vote, acceptation, refus, suppression, marquage « effectué », réglages.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const Suggestion = require("../models/suggestion");
const { journalActif } = require("../utils/journal");

// Gestion des suggestions
async function sendLogMessage(interaction, message) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });

  if (serverConfig && serverConfig.logChannelID && journalActif(serverConfig, "suggestions")) {
    const logChannel = interaction.guild.channels.cache.get(serverConfig.logChannelID);
    if (logChannel) {
      const logEmbed = new EmbedBuilder()
        .setColor("Blue")
        .setTitle(message)
        .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL({ dynamic: true }) })
        .setTimestamp();

      await logChannel.send({ embeds: [logEmbed] });
    }
  }
}
async function handleAcceptSugg(interaction, suggestionMessageID) {
  const suggestion = await Suggestion.findOne({ messageID: suggestionMessageID });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion n'a pas été trouvée.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const hasVotedUp = suggestion.upvotes.includes(interaction.user.id);
  const hasVotedDown = suggestion.downvotes.includes(interaction.user.id);

  if (hasVotedUp || hasVotedDown) {
    const alreadyVotedMessage = hasVotedUp
      ? "🚫丨**𝐎ops!** 𝐓u as déjà voté `𝐏𝐎𝐔𝐑` à cette suggestion, pas besoin de doubler la mise !"
      : "🚫丨**𝐇é!** 𝐓u as déjà voté `𝐂𝐎𝐍𝐓𝐑𝐄` à cette suggestion !";

    return interaction.reply({
      content: alreadyVotedMessage,
      flags: MessageFlags.Ephemeral,
    });
  }

  suggestion.upvotes.push(interaction.user.id);
  await suggestion.save();

  const embed = interaction.message.embeds[0];
  const newFieldValue = parseInt(embed.fields[1].value) + 1;
  embed.fields[1].value = newFieldValue.toString();

  const updatedEmbed = new EmbedBuilder()
    .setColor(embed.color)
    .setTitle(embed.title)
    .setDescription(embed.description)
    .setThumbnail(embed.thumbnail.url)
    .addFields(embed.fields);

  await interaction.message.edit({ embeds: [updatedEmbed] });
  await interaction.reply({ content: "**𝐌erci. 𝐓on vote a bien été pris en compte.** :bulb:", flags: MessageFlags.Ephemeral });

  await sendLogMessage(interaction, `✔️丨𝐕ient de voter **POUR** à la suggestion : \n\n\`${embed.description}\`.`);
}
async function handleNopSugg(interaction, suggestionMessageID) {
  const suggestion = await Suggestion.findOne({ messageID: suggestionMessageID });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion n'a pas été trouvée.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const hasVotedUp = suggestion.upvotes.includes(interaction.user.id);
  const hasVotedDown = suggestion.downvotes.includes(interaction.user.id);

  if (hasVotedUp || hasVotedDown) {
    const alreadyVotedMessage = hasVotedDown
      ? "🚫丨**𝐇é!** 𝐓u as déjà voté `𝐂𝐎𝐍𝐓𝐑𝐄` à cette suggestion !"
      : "🚫丨**𝐎ops!** 𝐓u as déjà voté `𝐏𝐎𝐔𝐑` à cette suggestion !";

    return interaction.reply({
      content: alreadyVotedMessage,
      flags: MessageFlags.Ephemeral,
    });
  }

  suggestion.downvotes.push(interaction.user.id);
  await suggestion.save();

  const embed = interaction.message.embeds[0];
  const newFieldValue = parseInt(embed.fields[2].value) + 1;
  embed.fields[2].value = newFieldValue.toString();

  const updatedEmbed = new EmbedBuilder()
    .setColor(embed.color)
    .setTitle(embed.title)
    .setDescription(embed.description)
    .setThumbnail(embed.thumbnail.url)
    .addFields(embed.fields);

  await interaction.message.edit({ embeds: [updatedEmbed] });
  await interaction.reply({ content: "**𝐌erci. 𝐓on vote a bien été pris en compte.** :bulb:", flags: MessageFlags.Ephemeral });

  await sendLogMessage(interaction, `❌丨𝐕ient de voter **CONTRE** à la suggestion : \n\n\`${embed.description}\`.`);
}
async function handleDeleteSugg(interaction, suggestionMessageID) {
  const suggestion = await Suggestion.findOne({ messageID: suggestionMessageID });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion est introuvable dans la base de données.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const suggestionMessage = await interaction.channel.messages.fetch(suggestionMessageID).catch(() => null);

  if (!suggestionMessage) {
    return interaction.reply({
      content: "❌丨𝐋e message de la suggestion est introuvable ou a déjà été supprimé.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await suggestionMessage.delete();
  await Suggestion.deleteOne({ messageID: suggestionMessageID });

  await interaction.reply({
    content: "✅丨𝐋a suggestion a été supprimée avec succès.",
    flags: MessageFlags.Ephemeral,
  });

  await sendLogMessage(interaction, `🗑️丨La suggestion \`${suggestion.suggestionText}\` a été supprimée par **${interaction.user.tag}**.`);
}
async function handleMarkAsDone(interaction, suggestionMessageID) {
  const suggestion = await Suggestion.findOne({ messageID: suggestionMessageID });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion n'a pas été trouvée.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const suggestionMessage = await interaction.channel.messages.fetch(suggestionMessageID).catch(() => null);

  if (!suggestionMessage) {
    return interaction.reply({
      content: "❌丨𝐋e message original de la suggestion est introuvable.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const embed = suggestionMessage.embeds[0];
  const today = new Date();
  const formattedDate = today.toLocaleDateString('fr-FR');

  const updatedFields = embed.fields.filter(field => !field.name.includes("𝐏our") && !field.name.includes("𝐂ontre"));

  const updatedEmbed = new EmbedBuilder()
    .setColor("Green")
    .setTitle(embed.title)
    .setDescription(embed.description)
    .setThumbnail(embed.thumbnail.url)
    .addFields(updatedFields)
    .setFooter({ text: `丨𝐄ffectué le ${formattedDate}`, iconURL: interaction.guild.iconURL() });

  await suggestionMessage.edit({ embeds: [updatedEmbed], components: [] });
  await Suggestion.deleteOne({ messageID: suggestionMessageID });

  await interaction.reply({
    content: "✅丨𝐋a suggestion a été marquée comme effectuée.",
    flags: MessageFlags.Ephemeral,
  });

  await sendLogMessage(interaction, `✔️丨La suggestion \`${embed.description}\` a été marquée comme effectuée par **${interaction.user.tag}**.`);
}
async function handleRecycleVotes(interaction, suggestionMessageID) {
  const suggestion = await Suggestion.findOne({
    serverID: interaction.guild.id,
    messageID: suggestionMessageID,
  });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion n'a pas été trouvée dans la base de données.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const suggestionMessage = await interaction.channel.messages.fetch(suggestionMessageID).catch(() => null);

  if (!suggestionMessage) {
    return interaction.reply({
      content: "❌丨𝐋e message original de la suggestion est introuvable.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const embed = suggestionMessage.embeds[0];

  const isAlreadyZeroInEmbed = embed.fields.some(field => field.name.includes("𝐏our") && field.value === "0") &&
    embed.fields.some(field => field.name.includes("𝐂ontre") && field.value === "0");

  const isAlreadyZeroInDB = suggestion.upvotes.length === 0 && suggestion.downvotes.length === 0;

  if (isAlreadyZeroInEmbed && isAlreadyZeroInDB) {
    return interaction.reply({
      content: "⚠️丨𝐋es votes sont déjà à zéro.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // Mettre à jour les champs des votes dans l'embed
  const updatedFields = embed.fields.map(field => {
    if (field.name.includes("𝐏our")) {
      return { name: field.name, value: "0", inline: true };
    }
    if (field.name.includes("𝐂ontre")) {
      return { name: field.name, value: "0", inline: true };
    }
    return field;
  });

  const updatedEmbed = new EmbedBuilder()
    .setColor(embed.color)
    .setTitle(embed.title)
    .setDescription(embed.description)
    .setThumbnail(embed.thumbnail.url)
    .addFields(updatedFields);

  await suggestionMessage.edit({ embeds: [updatedEmbed] });

  // Remettre les votes à zéro dans la base de données
  await Suggestion.updateOne(
    { serverID: interaction.guild.id, messageID: suggestionMessageID },
    { $set: { upvotes: [], downvotes: [] } }
  );

  await interaction.reply({
    content: "♻️丨𝐋es votes ont été remis à zéro avec succès.",
    flags: MessageFlags.Ephemeral,
  });

  await sendLogMessage(interaction, `♻️丨Les votes de la suggestion \`${embed.description}\` ont été réinitialisés par **${interaction.user.tag}**.`);
}
async function handleConfigSugg(interaction, suggestionMessageID) {
  const serverConfig = await ServerConfig.findOne({
    serverID: interaction.guild.id,
  });

  if (!serverConfig || !serverConfig.ticketAdminRoleID) {
    return interaction.reply({
      content: "**𝐀ction impossible car la configuration du rôle administrateur n'a pas été définie dans le `/setconfig`.**",
      flags: MessageFlags.Ephemeral,
    });
  }

  const member = interaction.guild.members.cache.get(interaction.user.id);
  const adminRole = interaction.guild.roles.cache.get(serverConfig.ticketAdminRoleID);

  if (!adminRole || !member.roles.cache.has(adminRole.id)) {
    return interaction.reply({
      content: "𝐌on petit... 𝐃ésolé, mais tu n'as pas la permission d'utiliser ce bouton.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // Récupère la suggestion en fonction de serverID et messageID
  const suggestion = await Suggestion.findOne({
    serverID: interaction.guild.id,
    messageID: suggestionMessageID,  // Utilise suggestionMessageID
  });

  if (!suggestion) {
    return interaction.reply({
      content: "❌丨𝐋a suggestion est introuvable dans la base de données.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`SUGG_DELETE_SUGGESTION_${suggestionMessageID}`)  // Ajout de suggestionMessageID
      .setLabel("Supprimer")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`SUGG_MARK_DONE_${suggestionMessageID}`)  // Ajout de suggestionMessageID
      .setLabel("Effectuer")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`SUGG_RECYCLE_VOTES_${suggestionMessageID}`)  // Ajout de suggestionMessageID
      .setEmoji("♻")
      .setStyle(ButtonStyle.Secondary)
  );

  await interaction.reply({
    content: "**𝐐ue veux-tu faire avec cette suggestion ?**\n𝐀ttention néanmoins à ne pas faire n'importe quoi. :no_pedestrians:",
    components: [row],
    flags: MessageFlags.Ephemeral,
  });
}

// Actions sur une suggestion : SUGG_<ACTION>_<id> ou SUGG_<ACTION>_<SOUS_ACTION>_<id>.
// Renvoie true quand l'interaction est traitée. Renvoie false pour les autres identifiants
// SUGG_ (ex. SUGG_DESAC, à 2 segments) : le dispatch doit alors continuer jusqu'à
// reinitialiserSalonSuggestions.
async function gererActionSuggestion(interaction) {
  if (!interaction.customId?.startsWith("SUGG_")) return false;
  const customIdParts = interaction.customId.split('_');

  if (customIdParts.length === 3) {
    const action = customIdParts[1];
    const suggestionMessageID = customIdParts[2];

    switch (action) {
      case "ACCEPTSUGG":
        await handleAcceptSugg(interaction, suggestionMessageID);
        break;
      case "NOPSUGG":
        await handleNopSugg(interaction, suggestionMessageID);
        break;
      case "CONFIGSUGG":
        await handleConfigSugg(interaction, suggestionMessageID);
        break;
      default:
        await interaction.reply({
          content: "❌丨Action inconnue.",
          flags: MessageFlags.Ephemeral,
        });
    }
    return true;
  }

  if (customIdParts.length === 4) {
    const action = `${customIdParts[1]}_${customIdParts[2]}`;
    const suggestionMessageID = customIdParts[3];

    switch (action) {
      case "DELETE_SUGGESTION":
        await handleDeleteSugg(interaction, suggestionMessageID);
        break;
      case "MARK_DONE":
        await handleMarkAsDone(interaction, suggestionMessageID);
        break;
      case "RECYCLE_VOTES":
        await handleRecycleVotes(interaction, suggestionMessageID);
        break;
      default:
        await interaction.reply({
          content: "❌丨Action inconnue.",
          flags: MessageFlags.Ephemeral,
        });
    }
    return true;
  }

  return false;
}

async function reinitialiserSalonSuggestions(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    console.error('ServerConfig not found for server ID:', serverID);
    return;
  }

  serverConfig.suggestionsChannelID = null;
  serverConfig.suggestionsChannelName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: 'Le __salon__ pour les 𝐒uggestions a été réinitialisé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error updating ServerConfig:', error);
  }
}

module.exports = { gererActionSuggestion, reinitialiserSalonSuggestions };
