const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, StringSelectMenuBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { updateConfigEmbed } = require("../utils/updateconfigEmbed");
const { buildBaseSelectMenuRow, construireComposantsLog } = require("../utils/menuSetconfig");
const { construireEcranLog } = require("../utils/logEcran");
const { assurerFilErreurs } = require("../utils/filErreurs");
const { CLES_JOURNAUX, MENUS_JOURNAUX } = require("../utils/journal");

// Écrans /setconfig des salons des logs et du règlement, et réinitialisations des annonces, de la bienvenue et des
// implications. Un gestionnaire marqué « poursuivre » dans Events/interactionCreate.js renvoie true quand l'ancien bloc
// s'arrêtait là (return) : sinon la chaîne de routage continue, comme avant.

// Copie des rangées du message avec tous les boutons et menus désactivés.
function disableComponents(components) {
  return components.map(row => {
    const newRow = ActionRowBuilder.from(row);
    newRow.components = row.components.map(c =>
      c.data
        ? ButtonBuilder.from(c).setDisabled(true)
        : StringSelectMenuBuilder.from(c).setDisabled(true)
    );
    return newRow;
  });
}

// Boutons « Ajouter / Modifier » et « Réinitialiser » du règlement, avec le menu de base.
function boutonsRegl(hasReglChannel = false) {
  const reglButton = new ButtonBuilder()
    .setCustomId("REGL_BUTTON")
    .setEmoji(hasReglChannel ? "📝" : "➕")
    .setLabel(hasReglChannel ? "丨𝐌odifier 𝐒alon" : "丨𝐀jouter 𝐒alon")
    .setStyle(ButtonStyle.Primary);

  const resetButton = new ButtonBuilder()
    .setCustomId("REGL_DESAC")
    .setEmoji("❌")
    .setLabel("丨𝐑éinitialiser")
    .setStyle(ButtonStyle.Danger)
    .setDisabled(!hasReglChannel);

  const buttonsRow = new ActionRowBuilder().addComponents(
    reglButton,
    resetButton
  );

  return [buttonsRow, buildBaseSelectMenuRow("after")];
}

// Bouton « Ajouter / Modifier » : remplace les boutons par un menu des salons texte du serveur (25 au plus).
async function ouvrirChoixSalonTexte(interaction, idMenu, placeholder) {
  const textChannels = interaction.guild.channels.cache
    .filter(c => c.type === ChannelType.GuildText)
    .map(c => ({
      label: c.name,
      value: c.id
    }))
    .slice(0, 25);

  if (!textChannels.length) return true;

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId(idMenu)
    .setPlaceholder(placeholder)
    .addOptions(textChannels);

  const selectRow = new ActionRowBuilder().addComponents(selectMenu);

  const disabledRows = disableComponents(interaction.message.components);
  const buttonsRow = disabledRows[0];

  await interaction.update({
    components: [buttonsRow, selectRow]
  });
}

function ouvrirChoixSalonLogs(interaction) {
  return ouvrirChoixSalonTexte(interaction, "LOG_SELECT_CHANNEL", "丨𝐒électionne le salon des logs");
}

function ouvrirChoixSalonReglement(interaction) {
  return ouvrirChoixSalonTexte(interaction, "REGL_SELECT_CHANNEL", "丨𝐒électionne le salon du règlement");
}

// Bouton « Réinitialiser » du salon des logs : efface le salon enregistré. Les journaux gardent leur réglage.
async function reinitialiserSalonLogs(interaction) {
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      logChannelID: null,
      logChannelName: "𝐍on défini"
    }
  );

  const configuration = await ServerConfig.findOne({ serverID: interaction.guild.id });
  await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", construireComposantsLog(false, configuration?.journauxDesactives));
}

// Menu du salon des logs : enregistre le salon choisi, prépare son fil d'erreurs et redessine l'écran.
async function enregistrerSalonLogs(interaction) {
  const channelId = interaction.values[0];
  const channel = interaction.guild.channels.cache.get(channelId);
  if (!channel) {
    const configuration = await ServerConfig.findOne({ serverID: interaction.guild.id });
    await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", construireComposantsLog(false, configuration?.journauxDesactives));
    return true;
  }

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      logChannelID: channelId,
      logChannelName: channel.name
    },
    { upsert: true }
  );

  // Le fil ERROR du salon Log reçoit les rapports d'erreurs : il est préparé tout de suite.
  assurerFilErreurs(channel).catch((erreur) => console.error("[ERREURS] Fil ERROR impossible à préparer :", erreur));

  const serverConfig = await ServerConfig.findOne({
    serverID: interaction.guild.id
  });

  await updateConfigEmbed(interaction, "𝐒alon actuel", channel.name, construireComposantsLog(!!serverConfig?.logChannelID, serverConfig?.journauxDesactives));
}

// Écran Log à partir de la configuration lue en base. La liste des journaux coupés est celle qu'on vient d'enregistrer.
function ecranLog(configuration, journauxDesactives) {
  return construireEcranLog({
    logChannelID: configuration?.logChannelID,
    logChannelName: configuration?.logChannelName,
    journauxDesactives,
  });
}

// Enregistre la liste des journaux coupés, puis redessine l'écran Log en entier : le compteur suit la modification.
async function enregistrerLesJournaux(interaction, journauxDesactives) {
  await ServerConfig.findOneAndUpdate({ serverID: interaction.guild.id }, { journauxDesactives });
  const configuration = await ServerConfig.findOne({ serverID: interaction.guild.id });

  await interaction.update(ecranLog(configuration, journauxDesactives));
}

// Un des trois menus des journaux (catégorie Log de /setconfig) : une case cochée garde son journal actif, une case décochée
// le coupe. Les journaux des autres thèmes gardent leur état. L'ancien menu unique (LOG_JOURNAUX) couvre tous les journaux.
async function enregistrerJournaux(interaction) {
  const theme = MENUS_JOURNAUX.find((menu) => menu.id === interaction.customId);
  const groupe = theme ? theme.cles : CLES_JOURNAUX;
  const actifs = new Set(interaction.values ?? []);
  const configuration = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const coupesAilleurs = Array.from(configuration?.journauxDesactives ?? []).filter((cle) => !groupe.includes(cle));
  const coupesDansLeMenu = groupe.filter((cle) => !actifs.has(cle));
  return enregistrerLesJournaux(interaction, [...coupesAilleurs, ...coupesDansLeMenu]);
}

// Boutons « Tout activer » et « Tout couper » (catégorie Log) : tous les journaux passent actifs, ou tous sont coupés.
function activerTousLesJournaux(interaction) {
  return enregistrerLesJournaux(interaction, []);
}

function couperTousLesJournaux(interaction) {
  return enregistrerLesJournaux(interaction, CLES_JOURNAUX.slice());
}

// Menu du salon du règlement : enregistre le salon choisi et redessine l'écran.
async function enregistrerSalonReglement(interaction) {
  const channelId = interaction.values[0];
  const channel = interaction.guild.channels.cache.get(channelId);
  if (!channel) {
    await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", boutonsRegl(false));
    return true;
  }

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      reglementChannelID: channelId,
      reglementChannelName: channel.name
    },
    { upsert: true }
  );

  const serverConfig = await ServerConfig.findOne({
    serverID: interaction.guild.id
  });

  await updateConfigEmbed(interaction, "𝐒alon actuel", channel.name, boutonsRegl(!!serverConfig?.reglementChannelID));
}

// Bouton « Réinitialiser » du règlement : efface le salon et le rôle du règlement.
async function reinitialiserSalonReglement(interaction) {
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    {
      reglementChannelID: null,
      reglementChannelName: "𝐍on défini",
      roleReglementID: null,
      roleReglementName: null
    }
  );

  await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", boutonsRegl(false));
}

// Bouton « Réinitialiser » des annonces : efface le salon des annonces.
async function reinitialiserSalonAnnonces(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    await interaction.reply({ content: "❌丨Configuration du serveur introuvable.", flags: MessageFlags.Ephemeral });
    return true;
  }

  serverConfig.AnnoucementChannelID = null;
  serverConfig.AnnoucementChannelName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: "Le __salon__ pour les 𝐀nnonces a été réinitialisé avec succès !", flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Erreur lors de la mise à jour de la configuration du serveur:', error);
    await interaction.reply({ content: "❌丨Erreur lors de la réinitialisation du salon Annonces.", flags: MessageFlags.Ephemeral });
  }
}

// Bouton « Réinitialiser » de la bienvenue : efface le salon et le rôle de bienvenue.
async function reinitialiserSalonBienvenue(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    console.error('ServerConfig not found for server ID:', serverID);
    return true;
  }

  serverConfig.welcomeChannelID = null;
  serverConfig.welcomeChannelName = null;
  serverConfig.roleWelcomeID = null;
  serverConfig.roleWelcomeName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: 'Le __salon__ ainsi que le __rôle__ de 𝐖elcome ont été réinitialisées avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error updating ServerConfig:', error);
  }
}

// Bouton « Réinitialiser » des implications : efface le salon des implications.
async function reinitialiserSalonImplications(interaction) {
  const serverID = interaction.guild.id;
  const serverConfig = await ServerConfig.findOne({ serverID: serverID });

  if (!serverConfig) {
    console.error('ServerConfig not found for server ID:', serverID);
    return true;
  }

  serverConfig.implicationsChannelID = null;
  serverConfig.implicationsChannelName = null;

  try {
    await serverConfig.save();
    await interaction.reply({ content: 'Le __salon__ pour l\'𝐈mplications a été réinitialisé avec succès !', flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('Error updating ServerConfig:', error);
  }
}

module.exports = {
  ouvrirChoixSalonLogs,
  reinitialiserSalonLogs,
  enregistrerSalonLogs,
  enregistrerJournaux,
  activerTousLesJournaux,
  couperTousLesJournaux,
  ouvrirChoixSalonReglement,
  enregistrerSalonReglement,
  reinitialiserSalonReglement,
  reinitialiserSalonAnnonces,
  reinitialiserSalonBienvenue,
  reinitialiserSalonImplications,
};
