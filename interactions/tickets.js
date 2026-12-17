// Tickets : ouverture depuis le panneau, prise en charge, verrouillage, suppression et réglages /setconfig (salon, rôle, publication).
// Le dispatch reste dans Events/interactionCreate.js : ce module ne contient que les actions.
const { journaliserErreur } = require("../utils/erreurs");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { ouvrirTicket, basculerBlocage, envoyerPanneauTicket, prendreEnCharge, fermerTicket } = require("../utils/tickets");
const { reinitialiserMenu } = require("../utils/menuReset");
const { menuSalon, menuRole, erreurRoleAttribuable } = require("../utils/saisies");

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
  // Le transcript peut prendre quelques secondes : on acquitte tout de suite, pour que Discord n'affiche pas d'échec.
  await interaction.deferUpdate().catch(journaliserErreur("tickets : accusé de réception du transcript"));
  await fermerTicket(interaction.channel, { par: interaction.user, raison: "Ticket supprimé" });
}

async function basculerVerrouTicket(interaction) {
  await basculerBlocage(interaction);
}

async function prendreTicket(interaction) {
  await prendreEnCharge(interaction);
}

async function demanderSalonTickets(interaction) {
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le salon des `𝐓ickets` dans le menu ci-dessous.",
    components: [menuSalon("TICKET_SALON_SELECT", "Salon des tickets")],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerSalonTickets(interaction) {
  const salon = interaction.channels?.get(interaction.values[0]) ?? interaction.guild.channels.cache.get(interaction.values[0]);
  if (!salon) {
    return interaction.update({ content: "😵丨𝐒alon invalide. 𝐓u m'as mis quoi ton code de carte bleue ou quoi ?", components: [] });
  }
  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { ticketChannelID: salon.id, ticketChannelName: salon.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `🤘丨𝐋e salon pour les \`𝐓ickets\` a été mis à jour avec succès : **${salon.name}**.`, components: [] });
}

async function publierPanneauTicket(interaction, bot) {
  return envoyerPanneauTicket(interaction, bot);
}

async function demanderRoleTickets(interaction) {
  if (!interaction.guild) {
    return interaction.reply({ content: "Cette commande ne peut être utilisée que dans une guilde.", flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: "🙏🏻丨𝐂hoisis le rôle `𝐀dministrateur` de ton serveur dans le menu ci-dessous.",
    components: [menuRole("TICKET_ROLE_SELECT", "Rôle administrateur")],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerRoleTickets(interaction) {
  const botMember = await interaction.guild.members.fetch(interaction.client.user.id).catch(console.error);
  if (!botMember) {
    return interaction.update({ content: "Erreur : Impossible de récupérer les informations du bot dans la guilde.", components: [] });
  }
  const role = interaction.roles?.get(interaction.values[0]) ?? interaction.guild.roles.cache.get(interaction.values[0]);
  const erreur = erreurRoleAttribuable(role, { guildId: interaction.guild.id, positionBot: botMember.roles.highest.position });
  if (erreur) return interaction.update({ content: erreur, components: [] });

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { ticketAdminRoleID: role.id, ticketAdminRoleName: role.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `🤘丨𝐋e rôle \`𝐀dministrateur\` a été mis à jour avec succès : **${role.name}**.`, components: [] });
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

module.exports = { ouvrirTicketDepuisMenu, ouvrirTicketAncienPanneau, demanderSuppressionTicket, supprimerSalonTicket, basculerVerrouTicket, prendreTicket, demanderSalonTickets, publierPanneauTicket, demanderRoleTickets, reinitialiserTickets, enregistrerSalonTickets, enregistrerRoleTickets };
