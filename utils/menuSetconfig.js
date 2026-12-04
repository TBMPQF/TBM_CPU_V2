// Menu principal de /setconfig : une seule liste, utilisée par la commande et par tous les écrans de configuration.
const { ActionRowBuilder, StringSelectMenuBuilder } = require("discord.js");

const OPTIONS = [
  { label: "丨𝐋og", emoji: "📝", value: "LOG" },
  { label: "丨𝐓witch", emoji: "🎥", value: "TWITCH" },
  { label: "丨𝐑èglement", emoji: "📜", value: "REGLEMENT" },
  { label: "丨𝐑ôles 𝐌enu", emoji: "🎭", value: "ROLECHANNEL" },
  { label: "丨𝐖elcome", emoji: "👋", value: "WELCOME" },
  { label: "丨𝐈mplications", emoji: "🏆", value: "IMPLICATION" },
  { label: "丨𝐒uggestions", emoji: "💡", value: "SUGGESTION" },
  { label: "丨𝐃aily", emoji: "💵", value: "DAILY" },
  { label: "丨𝐒aviez-vous", emoji: "🧠", value: "SAVIEZVOUS" },
  { label: "丨𝐑ôles des 𝐍iveaux", emoji: "🧪", value: "ROLES" },
  { label: "丨𝐓icket", emoji: "🎫", value: "TICKET" },
  { label: "丨𝐁ingo", emoji: "🎱", value: "BINGO" },
  { label: "丨𝐁outique", emoji: "🛒", value: "BOUTIQUE" },
];

// mode « after » : texte affiché quand le menu revient après une modification.
function buildBaseSelectMenuRow(mode = "base") {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("setConfigCustomID")
      .setPlaceholder(mode === "after" ? "𝐐ue veux-tu configurer d'autre ?" : "𝐐ue veux-tu configurer ?")
      .addOptions(OPTIONS)
  );
}

module.exports = { buildBaseSelectMenuRow, OPTIONS };
