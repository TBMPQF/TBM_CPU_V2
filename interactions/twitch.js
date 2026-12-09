// Streamers Twitch : réglages /setconfig (salon, rôle, délai d'inactivité) et gestion de la liste des streamers.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { ActionRowBuilder, ButtonBuilder, EmbedBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const interactionSetConfig = require("../Events/interactionsetconfig");
const ServerConfig = require("../models/serverConfig");
const TwitchStreamers = require("../models/TwitchStreamers");
const { DELAIS_INACTIVITE } = require("../utils/twitchInactivite");
const { deleteMessage } = require("../utils/deleteMessage");

async function demanderSalonTwitch(interaction) {
  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre l'**ID** du salon `𝐓witch` désiré (clique droit dessus ◟**Copier l'identifiant du salon**).";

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
          const errorMsg = await interaction.followUp({ content: "😵丨𝐒alon invalide. 𝐘é pas trouvé ton salone (*accent espagnol*).", flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }
      await ServerConfig.findOneAndUpdate(
          { serverID: interaction.guild.id },
          {
              TwitchChannelID: channelId,
              TwitchChannelName: channel.name
          },
          { upsert: true, new: true }
      );
      const successMsg = await interaction.followUp({ content: `🤘丨𝐋e salon \`𝐓witch\` a été mis à jour avec succès : **${channel.name}**.`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time" && !messageDeleted) { 
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse, j'ai lu une bibliothèque entière en t'attendant.", flags: MessageFlags.Ephemeral });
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

async function afficherListeStreamers(interaction) {
  const streamersList = await TwitchStreamers.find({ serverID: interaction.guild.id });

  let embedDescription;

  if (streamersList.length === 0) {
      embedDescription = "👻丨𝐀ucun streamer n'est actuellement enregistré.\n\n𝐍'aie pas peur, enregistre ton premier streamer en cliquant ci-dessous !";
  } else {
      embedDescription = streamersList.map((streamer, index) => 
          `**${index + 1}.** 𝐓witch: [${streamer.twitchUsername}](https://www.twitch.tv/${streamer.twitchUsername})\n𝐃iscord: <@${streamer.discordUserID}>`
      ).join("\n\n");
  }

  const embed = new EmbedBuilder()
      .setColor('#9146FF')
      .setTitle("🎥丨𝐋iste des Streamers enregistrés")
      .setDescription(embedDescription)
      .setFooter({ text: "Utilise les boutons ci-dessous pour ajouter ou supprimer un streamer." });

  const row = new ActionRowBuilder()
      .addComponents(
          new ButtonBuilder()
              .setCustomId("TWITCH_ADD_STREAMER")
              .setLabel("+1")
              .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
              .setCustomId("TWITCH_REMOVE_STREAMER")
              .setLabel("-1")
              .setStyle(ButtonStyle.Danger)
      );

  await interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral });
}

async function demanderAjoutStreamer(interaction) {
  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre avec le **`pseudo 𝐓witch et l'ID Discord`** du streamer *(séparés par un espace TABITEADURCY 123456789)*.";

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
      followUpMessages.push(m);

      const [twitchUsername, discordUserID] = m.content.split(" ");
      if (!twitchUsername || !discordUserID) {
          const errorMsg = await interaction.followUp({ content: "😵丨𝐌auvaise syntaxe. Veuillez entrer un nom Twitch et un ID Discord.", flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }

      // Enregistre le streamer dans la base de données pour ce serveur
      await TwitchStreamers.create({
          twitchUsername,
          discordUserID,
          serverID: interaction.guild.id,  // Ajout de l'ID du serveur
          serverName: interaction.guild.name,  // Ajout du nom du serveur
      });

      const successMsg = await interaction.followUp({ content: `✅丨𝐋e streamer **${twitchUsername}** a été ajouté avec succès pour le serveur **${interaction.guild.name}** !`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time") {
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse.", flags: MessageFlags.Ephemeral });
          followUpMessages.push(timeoutMsg);
      }
      replyMessage.delete().catch(error => {
          if (error.code !== 10008) {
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

async function demanderRetraitStreamer(interaction) {
  const streamersList = await TwitchStreamers.find({ serverID: interaction.guild.id });

  if (streamersList.length === 0) {
      return interaction.reply({ content: "❌丨𝐀ucun streamer enregistré sur ce serveur à supprimer.", flags: MessageFlags.Ephemeral });
  }

  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre avec le `nom 𝐓witch` du streamer que tu souhaites supprimer.";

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
      followUpMessages.push(m);

      const twitchUsername = m.content.trim();
      // Recherche du streamer spécifiquement pour le serveur actuel
      const streamer = await TwitchStreamers.findOne({ 
          twitchUsername, 
          serverID: interaction.guild.id  // On filtre par serverID
      });

      if (!streamer) {
          const errorMsg = await interaction.followUp({ content: `😵丨𝐋e streamer **${twitchUsername}** n'existe pas dans la base de données pour ce serveur.`, flags: MessageFlags.Ephemeral });
          followUpMessages.push(errorMsg);
          return;
      }

      await TwitchStreamers.deleteOne({ 
          twitchUsername,
          serverID: interaction.guild.id  // Assure que l'on supprime uniquement pour le serveur actuel
      });

      const successMsg = await interaction.followUp({ content: `✅丨𝐋e streamer **${twitchUsername}** a été supprimé avec succès !`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time") {
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse.", flags: MessageFlags.Ephemeral });
          followUpMessages.push(timeoutMsg);
      }
      replyMessage.delete().catch(error => {
          if (error.code !== 10008) {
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

async function demanderRoleTwitch(interaction) {
  if (!interaction.guild) {
      return interaction.reply({ content: "Cette commande ne peut être utilisée que dans une guilde.", flags: MessageFlags.Ephemeral });
  }

  const botMember = await interaction.guild.members.fetch(interaction.client.user.id).catch(console.error);
  if (!botMember) {
      return interaction.reply({ content: "Erreur : Impossible de récupérer les informations du bot dans la guilde.", flags: MessageFlags.Ephemeral });
  }

  let secondsRemaining = 60;
  const originalContent = "🙏🏻丨𝐌erci de répondre en faisant un tag (@votre_rôle) pour le rôle `𝐓witch` de ton serveur.";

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
      await deleteMessage(m);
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
          { TwitchRoleID: role.id, TwitchRoleName: role.name },
          { upsert: true, new: true }
      );

      const successMsg = await interaction.followUp({ content: `🤘丨𝐋e rôle pour \`𝐓witch\` a été mis à jour avec succès : **${role.name}**.`, flags: MessageFlags.Ephemeral });
      followUpMessages.push(successMsg);
  });

  collector.on("end", async (collected, reason) => {
      if (reason === "time") {
          const timeoutMsg = await interaction.followUp({ content: "⏳丨𝐓emps écoulé pour la réponse, j'ai eu le temps de changer de carrière et d'avoir une promotion.", flags: MessageFlags.Ephemeral });
          followUpMessages.push(timeoutMsg);
      }
      replyMessage.delete().catch(error => {
          if (error.code === 10008) {
              // Ignorer si le message a déjà été supprimé
          } else {
              console.error('Erreur lors de la suppression du message initial :', error);
          }
      });
      setTimeout(() => {
          followUpMessages.forEach(msg => {
              msg.delete().catch(error => {
                  if (error.code === 10008) {
                      // Ignorer si le message a déjà été supprimé
                  } else {
                      console.error('Erreur lors de la suppression du message de suivi :', error);
                  }
              });
          });
      }, 1000);
  });
}

async function reinitialiserTwitch(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
      return interaction.reply({ content: "❌丨Configuration du serveur introuvable.", flags: MessageFlags.Ephemeral });
  }

  serverConfig.TwitchRoleID = null;
  serverConfig.TwitchRoleName = null;
  serverConfig.TwitchChannelID = null;
  serverConfig.TwitchChannelName = null;

  try {
      await serverConfig.save();
      await interaction.reply({ content: "Le __salon__ et le __rôle__ pour 𝐓witch a été réinitialisé avec succès !", flags: MessageFlags.Ephemeral });
  } catch (error) {
      console.error('Erreur lors de la mise à jour de la configuration du serveur:', error);
      await interaction.reply({ content: "❌丨Erreur lors de la réinitialisation du rôle et du salon Twitch.", flags: MessageFlags.Ephemeral });
  }
}

async function choisirDelaiInactivite(interaction) {
  const jours = Number(interaction.values[0]);
  if (!DELAIS_INACTIVITE.some((d) => d.jours === jours)) {
    return interaction.reply({ content: "❌丨Ce délai n'existe pas.", flags: MessageFlags.Ephemeral });
  }
  await ServerConfig.updateOne({ serverID: interaction.guild.id }, { TwitchDelaiInactiviteJours: jours });
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  return interaction.update(interactionSetConfig.construireVueTwitch(serverConfig));
}

module.exports = { demanderSalonTwitch, afficherListeStreamers, demanderAjoutStreamer, demanderRetraitStreamer, demanderRoleTwitch, reinitialiserTwitch, choisirDelaiInactivite };
