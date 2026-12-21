// Menu principal de /setconfig : une seule liste, utilisée par la commande et par tous les écrans de configuration.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require("discord.js");
const { construireLignesJournaux } = require("./journal");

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
  { label: "丨𝐌usique", emoji: "🎵", value: "MUSIQUE" },
  { label: "丨𝐑ôles des 𝐍iveaux", emoji: "🧪", value: "ROLES" },
  { label: "丨𝐓icket", emoji: "🎫", value: "TICKET" },
  { label: "丨𝐁ingo", emoji: "🎱", value: "BINGO" },
  { label: "丨𝐁outique", emoji: "🛒", value: "BOUTIQUE" },
  { label: "丨𝐅alconix", emoji: "🪙", value: "FALCONIX" },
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

// Écran du salon des logs : boutons du salon et « Tout activer / Tout couper », les trois menus des journaux (un par thème) et menu de base.
// Une case cochée garde son journal actif ; une case décochée le coupe (journauxDesactives dans la configuration).
function construireComposantsLog(hasLogChannel = false, journauxDesactives = []) {
  const boutonLog = new ButtonBuilder()
    .setCustomId("LOG_BUTTON")
    .setEmoji(hasLogChannel ? "📝" : "➕")
    .setLabel(hasLogChannel ? "𝐌odifier 𝐒alon" : "𝐀jouter 𝐒alon")
    .setStyle(hasLogChannel ? ButtonStyle.Primary : ButtonStyle.Success);

  const boutonReinitialiser = new ButtonBuilder()
    .setCustomId("LOG_DESAC")
    .setEmoji("❌")
    .setLabel("𝐑éinitialiser")
    .setStyle(ButtonStyle.Danger)
    .setDisabled(!hasLogChannel);

  const boutonToutActiver = new ButtonBuilder()
    .setCustomId("LOG_TOUT_ACTIVER")
    .setEmoji("✅")
    .setLabel("𝐓out 𝐚ctiver")
    .setStyle(ButtonStyle.Secondary);

  const boutonToutCouper = new ButtonBuilder()
    .setCustomId("LOG_TOUT_COUPER")
    .setEmoji("🚫")
    .setLabel("𝐓out 𝐜ouper")
    .setStyle(ButtonStyle.Secondary);

  return [
    new ActionRowBuilder().addComponents(boutonLog, boutonReinitialiser, boutonToutActiver, boutonToutCouper),
    ...construireLignesJournaux(journauxDesactives),
    buildBaseSelectMenuRow("after"),
  ];
}

module.exports = { buildBaseSelectMenuRow, construireComposantsLog, OPTIONS };
