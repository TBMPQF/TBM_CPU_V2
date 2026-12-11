// Saisies par menus : à la place d'un ID ou d'un tag tapé dans le salon, le bot affiche un menu (salon, rôle, membre,
// choix dans une liste) ou une fenêtre. Le réglage est enregistré à partir du choix, sans rien écrire dans le salon public.
const { ActionRowBuilder, ChannelSelectMenuBuilder, ChannelType, RoleSelectMenuBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder } = require("discord.js");

// Discord accepte au plus 25 options dans un menu déroulant.
const MAX_OPTIONS_MENU = 25;

// Pseudo Twitch : 1 à 25 caractères, lettres, chiffres et tirets bas.
const PSEUDO_TWITCH = /^[A-Za-z0-9_]{1,25}$/;

function menuSalon(customId, placeholder, types = [ChannelType.GuildText]) {
  return new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setChannelTypes(...types)
      .setMinValues(1)
      .setMaxValues(1)
  );
}

function menuRole(customId, placeholder) {
  return new ActionRowBuilder().addComponents(
    new RoleSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1)
  );
}

function menuMembre(customId, placeholder) {
  return new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1)
  );
}

// choix : [{ label, value, description? }]. Les valeurs en double sont retirées, et seules les 25 premières options sont proposées.
function menuChoix(customId, placeholder, choix) {
  const vues = new Set();
  const options = [];
  for (const { label, value, description } of choix) {
    if (vues.has(value) || options.length === MAX_OPTIONS_MENU) continue;
    vues.add(value);
    const option = { label, value };
    if (description) option.description = description;
    options.push(option);
  }
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options)
  );
}

// Renvoie le pseudo nettoyé s'il est valide, sinon null.
function pseudoTwitchValide(texte) {
  const pseudo = String(texte ?? "").trim();
  return PSEUDO_TWITCH.test(pseudo) ? pseudo : null;
}

// Rôle attribuable par le bot : il existe, n'est pas @everyone, et reste sous le rôle le plus élevé du bot.
// Renvoie le message d'erreur à afficher, ou null si le rôle convient.
function erreurRoleAttribuable(role, { guildId, positionBot }) {
  if (!role) return "😵丨𝐑ôle invalide/inexistant. 𝐂hoisis un rôle dans le menu.";
  if (role.id === guildId) return "😵丨𝐋e rôle `@everyone` ne peut pas être choisi ici.";
  if (role.position >= positionBot) return "↘️丨𝐋e rôle doit être inférieur à mon rôle le plus élevé.";
  return null;
}

module.exports = { MAX_OPTIONS_MENU, menuSalon, menuRole, menuMembre, menuChoix, pseudoTwitchValide, erreurRoleAttribuable };
