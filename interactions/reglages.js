// Réglages /setconfig par menus : salons (bienvenue, implications, suggestions, annonces) et rôles (bienvenue, règlement).
// Le bouton ouvre un menu éphémère ; le réglage est enregistré à partir du choix, sans attendre de message tapé.
const { MessageFlags } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { menuSalon, menuRole, erreurRoleAttribuable } = require("../utils/saisies");

const SALON_INVALIDE = "😵丨𝐒alon invalide. 𝐄ssaie avec un salon qui existe non ?";
const ROLE_BOT_INDISPONIBLE = "Erreur : Impossible de récupérer les informations du bot dans la guilde.";

// Réglages de salon : menu, texte affiché, champs enregistrés et confirmation.
const SALONS = {
  bienvenue: {
    menu: "WELCOME_SALON_SELECT",
    placeholder: "Salon de bienvenue",
    demande: "🙏🏻丨𝐂hoisis le salon de `𝐁ienvenue` dans le menu ci-dessous.",
    id: "welcomeChannelID",
    nom: "welcomeChannelName",
    confirmation: "🤘丨𝐋e salon de `𝐁ienvenue` a été mis à jour avec succès",
  },
  implications: {
    menu: "IMPLICATION_SALON_SELECT",
    placeholder: "Salon des implications",
    demande: "🙏🏻丨𝐂hoisis le salon des `𝐈mplications` dans le menu ci-dessous.",
    id: "implicationsChannelID",
    nom: "implicationsChannelName",
    confirmation: "🤘丨𝐋e salon pour les `𝐈mplications` a été mis à jour avec succès",
  },
  suggestions: {
    menu: "IDEE_SALON_SELECT",
    placeholder: "Salon des suggestions",
    demande: "🙏🏻丨𝐂hoisis le salon des `𝐒uggestions` dans le menu ci-dessous.",
    id: "suggestionsChannelID",
    nom: "suggestionsChannelName",
    confirmation: "🤘丨𝐋e salon pour les `𝐒uggestions` a été mis à jour avec succès",
  },
  annonces: {
    menu: "ANNONCE_SALON_SELECT",
    placeholder: "Salon des annonces",
    demande: "🙏🏻丨𝐂hoisis le salon des `𝐀nnonces` dans le menu ci-dessous.",
    id: "AnnoucementChannelID",
    nom: "AnnoucementChannelName",
    confirmation: "🤘丨𝐋e salon pour les `𝐀nnonces` a été mis à jour avec succès",
  },
};

// Réglages de rôle : même principe. Le rôle doit être attribuable par le bot (voir utils/saisies.js).
const ROLES = {
  bienvenue: {
    menu: "WELCOME_ROLE_SELECT",
    placeholder: "Rôle de bienvenue",
    demande: "🙏🏻丨𝐂hoisis le rôle `𝐁ienvenue` attribué à l'arrivée de tes utilisateurs, dans le menu ci-dessous.",
    id: "roleWelcomeID",
    nom: "roleWelcomeName",
    confirmation: "🤘丨𝐋e rôle de `𝐁ienvenue` a été mis à jour avec succès",
  },
  reglement: {
    menu: "REGL_ROLE_SELECT",
    placeholder: "Rôle du règlement",
    demande: "🙏🏻丨𝐂hoisis le rôle à donner lorsqu'un utilisateur validera le `𝐑èglement`, dans le menu ci-dessous.",
    id: "roleReglementID",
    nom: "roleReglementName",
    confirmation: "🤘丨𝐋e rôle pour le `𝐑èglement` a été mis à jour avec succès",
  },
};

// Le salon est lu dans le menu : le cache du serveur d'abord, ce que Discord a résolu ensuite.
function salonChoisi(interaction) {
  const id = interaction.values[0];
  return interaction.channels?.get(id) ?? interaction.guild.channels.cache.get(id) ?? null;
}

function roleChoisi(interaction) {
  const id = interaction.values[0];
  return interaction.roles?.get(id) ?? interaction.guild.roles.cache.get(id) ?? null;
}

async function demanderSalon(interaction, reglage) {
  return interaction.reply({
    content: reglage.demande,
    components: [menuSalon(reglage.menu, reglage.placeholder)],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerSalon(interaction, reglage) {
  const salon = salonChoisi(interaction);
  if (!salon) return interaction.update({ content: SALON_INVALIDE, components: [] });

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { [reglage.id]: salon.id, [reglage.nom]: salon.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `${reglage.confirmation} : **${salon.name}**.`, components: [] });
}

async function demanderRole(interaction, reglage) {
  if (!interaction.guild) {
    return interaction.reply({ content: "Cette commande ne peut être utilisée que dans une guilde.", flags: MessageFlags.Ephemeral });
  }
  return interaction.reply({
    content: reglage.demande,
    components: [menuRole(reglage.menu, reglage.placeholder)],
    flags: MessageFlags.Ephemeral,
  });
}

async function enregistrerRole(interaction, reglage) {
  const botMember = await interaction.guild.members.fetch(interaction.client.user.id).catch(console.error);
  if (!botMember) return interaction.update({ content: ROLE_BOT_INDISPONIBLE, components: [] });

  const role = roleChoisi(interaction);
  const erreur = erreurRoleAttribuable(role, { guildId: interaction.guild.id, positionBot: botMember.roles.highest.position });
  if (erreur) return interaction.update({ content: erreur, components: [] });

  await ServerConfig.findOneAndUpdate(
    { serverID: interaction.guild.id },
    { [reglage.id]: role.id, [reglage.nom]: role.name },
    { upsert: true, returnDocument: 'after' }
  );
  return interaction.update({ content: `${reglage.confirmation} : **${role.name}**.`, components: [] });
}

const demanderSalonBienvenue = (interaction) => demanderSalon(interaction, SALONS.bienvenue);
const enregistrerSalonBienvenue = (interaction) => enregistrerSalon(interaction, SALONS.bienvenue);
const demanderSalonImplications = (interaction) => demanderSalon(interaction, SALONS.implications);
const enregistrerSalonImplications = (interaction) => enregistrerSalon(interaction, SALONS.implications);
const demanderSalonIdees = (interaction) => demanderSalon(interaction, SALONS.suggestions);
const enregistrerSalonIdees = (interaction) => enregistrerSalon(interaction, SALONS.suggestions);
const demanderSalonAnnonces = (interaction) => demanderSalon(interaction, SALONS.annonces);
const enregistrerSalonAnnonces = (interaction) => enregistrerSalon(interaction, SALONS.annonces);
const demanderRoleBienvenue = (interaction) => demanderRole(interaction, ROLES.bienvenue);
const enregistrerRoleBienvenue = (interaction) => enregistrerRole(interaction, ROLES.bienvenue);
const demanderRoleReglement = (interaction) => demanderRole(interaction, ROLES.reglement);
const enregistrerRoleReglement = (interaction) => enregistrerRole(interaction, ROLES.reglement);

module.exports = {
  demanderSalonBienvenue,
  enregistrerSalonBienvenue,
  demanderSalonImplications,
  enregistrerSalonImplications,
  demanderSalonIdees,
  enregistrerSalonIdees,
  demanderSalonAnnonces,
  enregistrerSalonAnnonces,
  demanderRoleBienvenue,
  enregistrerRoleBienvenue,
  demanderRoleReglement,
  enregistrerRoleReglement,
  SALONS,
  ROLES,
};
