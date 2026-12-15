const crypto = require("crypto");
const { SlashCommandBuilder } = require("discord.js");
const { REST } = require("@discordjs/rest");
const { Routes } = require("discord.js");
const CommandesServeur = require("../../models/commandesServeur");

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
// une valeur invalide lève une erreur ici, avant toute publication. Exportée pour le test des commandes.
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

function nouveauRest(bot) {
  return new REST({ version: "10" }).setToken(bot.token);
}

// Liste envoyée à Discord, identique pour chaque serveur. Triée par nom : l'empreinte ne dépend ni de l'ordre de
// chargement des fichiers ni de l'ordre des commandes. Si une commande est invalide, lève une erreur avant tout envoi,
// et l'erreur nomme toutes les commandes refusées.
function corpsDesCommandes(bot) {
  const commandes = [];
  const refusees = [];

  bot.commands.forEach(command => {
    try {
      commandes.push(construireCommande(command).toJSON());
    } catch (erreur) {
      refusees.push(`« ${command.name} » : ${erreur.message}`);
    }
  });

  if (refusees.length > 0) {
    throw new Error(`${refusees.length} commande(s) refusée(s), aucune republiée : ${refusees.join(" ; ")}`);
  }
  return commandes.sort((a, b) => a.name.localeCompare(b.name));
}

function empreinteDe(corps) {
  return crypto.createHash("sha256").update(JSON.stringify(corps)).digest("hex");
}

// Empreinte publiée pour chaque serveur, en base. Si la lecture échoue, la liste est republiée (sans risque) ;
// si l'écriture échoue, le serveur sera republié au démarrage suivant.
const stockageParDefaut = {
  async lire(serveurID) {
    const entree = await CommandesServeur.findOne({ serverID: serveurID }).lean();
    return entree?.empreinte ?? null;
  },
  async ecrire(serveurID, empreinte) {
    await CommandesServeur.updateOne(
      { serverID: serveurID },
      { $set: { empreinte, publieeLe: new Date() } },
      { upsert: true }
    );
  },
};

// Publie la liste sur un serveur, sauf si elle y est déjà (même empreinte). Renvoie "inchangee" ou "publiee".
// Lève une erreur si Discord refuse : l'appelant décide de ce qu'il en fait.
async function publierSurServeur(rest, appId, serveurID, corps, empreinte, stockage) {
  const connue = await stockage.lire(serveurID).catch(() => null);
  if (connue === empreinte) return "inchangee";

  await rest.put(Routes.applicationGuildCommands(appId, serveurID), { body: corps });
  await stockage.ecrire(serveurID, empreinte).catch(erreur =>
    console.error(`[COMMANDES] Empreinte non enregistrée pour le serveur ${serveurID} :`, erreur)
  );
  return "publiee";
}

// Nouveau serveur (guildCreate) : seul ce serveur reçoit la liste. Renvoie "publiee" ou "inchangee".
async function chargerCommandesPourServeur(bot, guild, dependances = {}) {
  const corps = corpsDesCommandes(bot);
  const rest = dependances.rest ?? nouveauRest(bot);
  const stockage = dependances.stockage ?? stockageParDefaut;
  return publierSurServeur(rest, bot.user.id, guild.id, corps, empreinteDe(corps), stockage);
}

// Republie la liste sur chaque serveur où le bot est présent : les commandes d'un serveur se mettent à jour tout de
// suite, alors que les commandes globales peuvent mettre une heure. Une erreur sur un serveur est journalisée et notée
// dans le bilan, sans arrêter les autres. Les commandes globales sont retirées ensuite, sinon elles apparaîtraient en
// double ; si ce retrait échoue, l'erreur est levée (erreur globale, /health au rouge).
async function chargerCommandes(bot, dependances = {}) {
  const corps = corpsDesCommandes(bot);
  const rest = dependances.rest ?? nouveauRest(bot);
  const stockage = dependances.stockage ?? stockageParDefaut;
  const empreinte = empreinteDe(corps);
  const bilan = { nombreCommandes: corps.length, misesAJour: 0, inchangees: 0, echecs: [] };

  for (const guild of bot.guilds.cache.values()) {
    try {
      const statut = await publierSurServeur(rest, bot.user.id, guild.id, corps, empreinte, stockage);
      if (statut === "inchangee") bilan.inchangees++;
      else bilan.misesAJour++;
    } catch (erreur) {
      const message = erreur?.message ?? String(erreur);
      bilan.echecs.push({ serveurID: guild.id, erreur: message });
      console.error(`[COMMANDES] Serveur « ${guild.name} » (${guild.id}) : publication impossible : ${message}`);
    }
  }

  await rest.put(Routes.applicationCommands(bot.user.id), { body: [] });
  return bilan;
}

module.exports = chargerCommandes;
module.exports.construireCommande = construireCommande;
module.exports.chargerCommandesPourServeur = chargerCommandesPourServeur;
