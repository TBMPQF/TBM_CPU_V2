const { SlashCommandBuilder } = require("discord.js");
const { REST } = require("@discordjs/rest");
const { Routes } = require("discord.js");

const TYPES_OPTION = {
  1: "SubCommand",
  2: "SubCommandGroup",
  3: "String",
  4: "Integer",
  5: "Boolean",
  6: "User",
  7: "Channel",
  8: "Role",
  9: "Mentionable",
  10: "Number",
};

function ajouterOption(slashCommand, type, optionInfo) {
  switch (type) {
    case "SubCommand":
      return slashCommand.addSubcommand(option => option.setName(optionInfo.name).setDescription(optionInfo.description));
    case "SubCommandGroup":
      return slashCommand.addSubcommandGroup(option => option.setName(optionInfo.name).setDescription(optionInfo.description));
    case "String":
      return slashCommand.addStringOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Integer":
      return slashCommand.addIntegerOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Boolean":
      return slashCommand.addBooleanOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "User":
      return slashCommand.addUserOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Channel":
      return slashCommand.addChannelOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Role":
      return slashCommand.addRoleOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Mentionable":
      return slashCommand.addMentionableOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    case "Number":
      return slashCommand.addNumberOption(option => option.setName(optionInfo.name).setDescription(optionInfo.description).setRequired(optionInfo.required));
    default:
      throw new Error(`Unsupported option type: ${type}`);
  }
}

// La commande telle que Discord la reçoit. discord.js valide chaque valeur (nom, description, options) à cet appel :
// une valeur invalide lève une erreur ici, avant toute republication. Exportée pour le test des commandes.
function construireCommande(command) {
  const slashcommand = new SlashCommandBuilder()
    .setName(command.name.toLowerCase())
    .setDescription(command.description)
    .setDMPermission(command.dm)
    .setDefaultMemberPermissions(command.permission === "Aucune" ? null : command.permission);

  for (const option of command.options ?? []) {
    ajouterOption(slashcommand, TYPES_OPTION[option.type] || "Unknown", {
      name: option.name,
      description: option.description,
      required: option.required,
    });
  }
  return slashcommand;
}

// Republie la liste des commandes sur Discord et renvoie son nombre. Si une commande est invalide, rien n'est republié :
// la liste déjà en place reste, et l'erreur nomme toutes les commandes refusées.
async function chargerCommandes(bot) {
  const commandes = [];
  const refusees = [];

  bot.commands.forEach(command => {
    try {
      commandes.push(construireCommande(command));
    } catch (erreur) {
      refusees.push(`« ${command.name} » : ${erreur.message}`);
    }
  });

  if (refusees.length > 0) {
    throw new Error(`${refusees.length} commande(s) refusée(s), aucune republiée : ${refusees.join(" ; ")}`);
  }

  const rest = new REST({ version: "10" }).setToken(bot.token);
  await rest.put(Routes.applicationCommands(bot.user.id), { body: commandes });
  return commandes.length;
}

module.exports = chargerCommandes;
module.exports.construireCommande = construireCommande;
