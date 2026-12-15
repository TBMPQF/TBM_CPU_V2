// Streamers Twitch : réglages /setconfig (salon, rôle, délai d'inactivité) et gestion de la liste des streamers.
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { ActionRowBuilder, ButtonBuilder, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ButtonStyle, MessageFlags } = require("discord.js");
const interactionSetConfig = require("../Events/interactionsetconfig");
const ServerConfig = require("../models/serverConfig");
const TwitchStreamers = require("../models/TwitchStreamers");
const { DELAIS_INACTIVITE } = require("../utils/twitchInactivite");
const { menuSalon, menuRole, menuMembre, menuChoix, MAX_OPTIONS_MENU, pseudoTwitchValide, erreurRoleAttribuable } = require("../utils/saisies");

// Identifiants de la fenêtre d'ajout et des menus qui suivent (le pseudo est reporté dans l'identifiant du menu membre).
const PSEUDO_MODAL = "TWITCH_AJOUT_MODAL";
const PSEUDO_CHAMP = "TWITCH_PSEUDO";
const PREFIXE_MEMBRE_STREAMER = "TWITCH_MEMBRE_SELECT_";

async function demanderSalonTwitch(interaction) {
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le salon `𝐓witch` dans le menu ci-dessous.",
    components: [menuSalon("TWITCH_SALON_SELECT", "Salon Twitch")],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerSalonTwitch(interaction) {
  const salon = interaction.channels?.get(interaction.values[0]) ?? interaction.guild.channels.cache.get(interaction.values[0]);
  if (!salon) {
    return interaction.update({ content: "😵丨𝐒alon invalide. 𝐘é pas trouvé ton salone (*accent espagnol*).", components: [] });
  }
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { TwitchChannelID: salon.id, TwitchChannelName: salon.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `🤘丨𝐋e salon \`𝐓witch\` a été mis à jour avec succès : **${salon.name}**.`, components: [] });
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

// Étape 1 : une fenêtre demande le pseudo Twitch. Le membre Discord est choisi ensuite dans un menu.
async function demanderAjoutStreamer(interaction) {
  const modale = new ModalBuilder()
    .setCustomId(PSEUDO_MODAL)
    .setTitle("Ajouter un streamer")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId(PSEUDO_CHAMP)
          .setLabel("Pseudo Twitch du streamer")
          .setStyle(TextInputStyle.Short)
          .setPlaceholder("ex. monpseudo")
          .setMinLength(1)
          .setMaxLength(25)
          .setRequired(true)
      )
    );
  return interaction.showModal(modale);
}

// Étape 2 : le pseudo est validé, puis le membre Discord est choisi dans un menu.
async function recevoirPseudoStreamer(interaction) {
  const pseudo = pseudoTwitchValide(interaction.fields.getTextInputValue(PSEUDO_CHAMP));
  if (!pseudo) {
    return interaction.reply({ content: "😵丨𝐏seudo invalide. 𝐋es pseudos Twitch font de 1 à 25 caractères : lettres, chiffres et `_`.", flags: MessageFlags.Ephemeral });
  }
  if (await streamerDejaEnregistre(interaction.guild.id, pseudo)) {
    return interaction.reply({ content: `😵丨Le streamer **${pseudo}** est déjà enregistré sur ce serveur.`, flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: `🙏🏻丨𝐂hoisis le membre Discord de **${pseudo}** dans le menu ci-dessous.`,
    components: [menuMembre(PREFIXE_MEMBRE_STREAMER + pseudo, "Membre Discord du streamer")],
    flags: MessageFlags.Ephemeral,
  });
}

// Étape 3 : le streamer est enregistré pour ce serveur.
async function enregistrerStreamer(interaction) {
  const pseudo = pseudoTwitchValide(interaction.customId.slice(PREFIXE_MEMBRE_STREAMER.length));
  if (!pseudo) {
    return interaction.update({ content: "😵丨𝐏seudo invalide. 𝐑ecommence avec le bouton **+1**.", components: [] });
  }
  if (await streamerDejaEnregistre(interaction.guild.id, pseudo)) {
    return interaction.update({ content: `😵丨Le streamer **${pseudo}** est déjà enregistré sur ce serveur.`, components: [] });
  }
  await TwitchStreamers.create({
    twitchUsername: pseudo,
    discordUserID: interaction.values[0],
    serverID: interaction.guild.id,
    serverName: interaction.guild.name,
  });
  return interaction.update({ content: `✅丨𝐋e streamer **${pseudo}** a été ajouté avec succès pour le serveur **${interaction.guild.name}** !`, components: [] });
}

// Pseudo déjà présent sur ce serveur, sans tenir compte de la casse. Le pseudo a déjà été validé (lettres, chiffres, _).
async function streamerDejaEnregistre(serverID, pseudo) {
  return Boolean(await TwitchStreamers.exists({ serverID, twitchUsername: new RegExp(`^${pseudo}$`, "i") }));
}

// Le streamer se choisit dans la liste de ce serveur : plus besoin de taper son pseudo.
async function demanderRetraitStreamer(interaction) {
  const streamersList = await TwitchStreamers.find({ serverID: interaction.guild.id });
  if (streamersList.length === 0) {
    return interaction.reply({ content: "❌丨𝐀ucun streamer enregistré sur ce serveur à supprimer.", flags: MessageFlags.Ephemeral });
  }
  const choix = streamersList.map((streamer) => ({
    label: streamer.twitchUsername,
    value: streamer.twitchUsername,
    description: `Discord : ${streamer.discordUserID}`,
  }));
  const limite = streamersList.length > MAX_OPTIONS_MENU ? ` (les ${MAX_OPTIONS_MENU} premiers seulement)` : "";
  return interaction.reply({
    content: `🙏🏻丨𝐂hoisis le streamer à supprimer${limite}.`,
    components: [menuChoix("TWITCH_RETRAIT_SELECT", "Streamer à supprimer", choix)],
    flags: MessageFlags.Ephemeral,
  });
}

async function retirerStreamer(interaction) {
  const pseudo = interaction.values[0];
  const resultat = await TwitchStreamers.deleteOne({ twitchUsername: pseudo, serverID: interaction.guild.id });
  if (resultat.deletedCount === 0) {
    return interaction.update({ content: `😵丨𝐋e streamer **${pseudo}** n'existe plus sur ce serveur.`, components: [] });
  }
  return interaction.update({ content: `✅丨𝐋e streamer **${pseudo}** a été supprimé avec succès !`, components: [] });
}

async function demanderRoleTwitch(interaction) {
  if (!interaction.guild) {
    return interaction.reply({ content: "Cette commande ne peut être utilisée que dans une guilde.", flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le rôle `𝐓witch` de ton serveur dans le menu ci-dessous.",
    components: [menuRole("TWITCH_ROLE_SELECT", "Rôle Twitch")],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerRoleTwitch(interaction) {
  const botMember = await interaction.guild.members.fetch(interaction.client.user.id).catch(console.error);
  if (!botMember) {
    return interaction.update({ content: "Erreur : Impossible de récupérer les informations du bot dans la guilde.", components: [] });
  }
  const role = interaction.roles?.get(interaction.values[0]) ?? interaction.guild.roles.cache.get(interaction.values[0]);
  const erreur = erreurRoleAttribuable(role, { guildId: interaction.guild.id, positionBot: botMember.roles.highest.position });
  if (erreur) return interaction.update({ content: erreur, components: [] });

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { TwitchRoleID: role.id, TwitchRoleName: role.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `🤘丨𝐋e rôle pour \`𝐓witch\` a été mis à jour avec succès : **${role.name}**.`, components: [] });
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

module.exports = { demanderSalonTwitch, afficherListeStreamers, demanderAjoutStreamer, demanderRetraitStreamer, demanderRoleTwitch, reinitialiserTwitch, choisirDelaiInactivite, enregistrerSalonTwitch, recevoirPseudoStreamer, enregistrerStreamer, retirerStreamer, enregistrerRoleTwitch };
