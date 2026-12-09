// Tickets : ouverture depuis le panneau, verrouillage, suppression et réglages /setconfig (salon, rôle, publication).
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { ouvrirTicket, basculerBlocage, envoyerPanneauTicket } = require("../utils/tickets");
const { reinitialiserMenu } = require("../utils/menuReset");
const { deleteMessage } = require("../utils/deleteMessage");

async function ouvrirTicketDepuisMenu(interaction) {
  reinitialiserMenu(interaction); // le menu du panneau revient à sa version de base
  return ouvrirTicket(interaction, interaction.values[0]);
}

async function ouvrirTicketAncienPanneau(interaction) {
  await ouvrirTicket(interaction, null);
}

async function demanderSuppressionTicket(interaction) {
  const surbutton = new ActionRowBuilder()
    .addComponents(
      new ButtonBuilder()
        .setCustomId("VALID_DELETE")
        .setLabel("Oui")
        .setStyle(ButtonStyle.Danger)
    )
    .addComponents(
      new ButtonBuilder()
        .setCustomId("PAS_SUPPRIMER")
        .setLabel("Non")
        .setStyle(ButtonStyle.Primary)
    );

  await interaction.reply({
    content: "**Es-tu sur de vouloir supprimer ce ticket ?**",
    components: [surbutton],
    flags: MessageFlags.Ephemeral,
  });
}

async function supprimerSalonTicket(interaction) {
  await interaction.guild.channels.delete(interaction.channel);
}

async function basculerVerrouTicket(interaction) {
  await basculerBlocage(interaction);
}

async function demanderSalonTickets(interaction) {
  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre l'**ID** du salon pour les `𝐓ickets` désiré (clique droit dessus ◟**Copier l'identifiant du salon**).";

  const replyMessage = await interaction.reply({
      content: `${originalContent} ***${secondsRemaining}s***`,
      fetchReply: true
  });

  let followUpMessages = [];
  let messageDeleted = false;

  const interval = setInterval(() => {
      if (messageDeleted) {
          clearInterval(interval);
          return;
      }

      secondsRemaining--;
      if (secondsRemaining > 0) {
          replyMessage.edit(`${originalContent} ***${secondsRemaining}s***`).catch(error => {
              if (error.code === 10008) {
                  messageDeleted = true;
                  clearInterval(interval);
              } else {
                  console.error('Erreur lors de la mise à jour du message :', error);
              }
          });
      } else {
          clearInterval(interval);
      }
  }, 1000);

  const collector = interaction.channel.createMessageCollector({
      filter: (m) => m.author.id === interaction.user.id,
      time: 60000,
      max: 1
  });

  collector.on("collect", async (m) => {
      clearInterval(interval);
      followUpMessages.push(m);

      const channelId = m.content.trim();
      const channel = interaction.guild.channels.cache.get(channelId);
      if (!channel) {
          const errorMsg = await interaction.followUp({ content: "😵丨𝐒alon invalide. 𝐓u m'as mis quoi ton code de carte bleue ou quoi ?", flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }
      await ServerConfig.findOneAndUpdate(
          { serverID: interaction.guild.id },
          {
              ticketChannelID: channelId,
              ticketChannelName: channel.name
          },
          { upsert: true, new: true }
      );
      const successMsg = await interaction.followUp({ content: `🤘丨𝐋e salon pour les \`𝐓ickets\` a été mis à jour avec succès : **${channel.name}**.`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time" && !messageDeleted) {
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse, et j'ai déjà oublié pourquoi j'attendais...", flags: MessageFlags.Ephemeral });
          followUpMessages.push(timeoutMsg);
      }
      replyMessage.delete().catch(error => {
          if (error.code === 10008) {
              messageDeleted = true;
          } else {
              console.error('Erreur lors de la suppression du message initial :', error);
          }
      });
      setTimeout(() => {
          followUpMessages.forEach(msg => {
              msg.delete().catch(error => {
                  if (error.code !== 10008) {
                      console.error('Erreur lors de la suppression du message de suivi :', error);
                  }
              });
          });
      }, 1000);
  });
}

async function publierPanneauTicket(interaction, bot) {
  return envoyerPanneauTicket(interaction, bot);
}

async function demanderRoleTickets(interaction) {
  if (!interaction.guild) {
      return interaction.reply({ content: "Cette commande ne peut être utilisée que dans une guilde.", flags: MessageFlags.Ephemeral });
  }

  const botMember = await interaction.guild.members.fetch(interaction.client.user.id).catch(console.error);
  if (!botMember) {
      return interaction.reply({ content: "Erreur : Impossible de récupérer les informations du bot dans la guilde.", flags: MessageFlags.Ephemeral });
  }

  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre en faisant un tag (@votre_rôle) pour le rôle `𝐀dministrateur` de ton serveur.";

  const replyMessage = await interaction.reply({
      content: `${originalContent} ***${secondsRemaining}s***`,
      fetchReply: true
  });

  let followUpMessages = [];

  const interval = setInterval(() => {
      secondsRemaining--;
      if (secondsRemaining > 0) {
          replyMessage.edit(`${originalContent} ***${secondsRemaining}s***`).catch(error => {
              clearInterval(interval);
              console.error('Erreur lors de la mise à jour du message :', error);
          });
      } else {
          clearInterval(interval);
      }
  }, 1000);

  const collector = interaction.channel.createMessageCollector({
      filter: (m) => m.author.id === interaction.user.id,
      time: 60000,
      max: 1
  });

  collector.on("collect", async (m) => {
      clearInterval(interval);
      await deleteMessage(m)
      followUpMessages.push(m);

      const role = m.mentions.roles.first();
      if (!role) {
          const errorMsg = await interaction.followUp({ content: "😵丨𝐑ôle invalide/inexistant. 𝐎ublie pas l'arobase (*@*).", flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }

      if (role.position >= botMember.roles.highest.position) {
          const errorMsg = await interaction.followUp({ content: "↘️丨𝐋e rôle doit être inférieur à mon rôle le plus élevé.", flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }

      await ServerConfig.findOneAndUpdate(
          { serverID: interaction.guild.id },
          { ticketAdminRoleID: role.id, ticketAdminRoleName: role.name },
          { upsert: true, new: true }
      );

      const successMsg = await interaction.followUp({ content: `🤘丨𝐋e rôle \`𝐀dministrateur\` a été mis à jour avec succès : **${role.name}**.`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time") {
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse, tu as démêlé tous les fils de tes écouteurs ?", flags: MessageFlags.Ephemeral });
          followUpMessages.push(timeoutMsg);
      }
      replyMessage.delete().catch(error => {
          if (error.code === 10008) {
          } else {
              console.error('Erreur lors de la suppression du message initial :', error);
          }
      });
      setTimeout(() => {
          followUpMessages.forEach(msg => {
              msg.delete().catch(error => {
                  if (error.code === 10008) {
                  } else {
                      console.error('Erreur lors de la suppression du message de suivi :', error);
                  }
              });
          });
      }, 1000);
  });
}

async function reinitialiserTickets(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    console.error('ServerConfig not found for server ID:', serverID);
    return;
  }

  serverConfig.ticketChannelID = null;
  serverConfig.ticketChannelName = null;
  serverConfig.ticketAdminRoleID = null;
  serverConfig.ticketAdminRoleName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: 'Le __salon__ et le __rôle admin__ pour les 𝐓icket a été réinitialisé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error updating ServerConfig:', error);
  }
}

module.exports = { ouvrirTicketDepuisMenu, ouvrirTicketAncienPanneau, demanderSuppressionTicket, supprimerSalonTicket, basculerVerrouTicket, demanderSalonTickets, publierPanneauTicket, demanderRoleTickets, reinitialiserTickets };
