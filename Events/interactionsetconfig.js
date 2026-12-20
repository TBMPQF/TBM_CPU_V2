const {
  EmbedBuilder,
  ButtonBuilder,
  ActionRowBuilder,
  ButtonStyle,
} = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const Bingo = require("../models/bingo");
const { construireEcranBingo } = require("../utils/bingoEcran");
const { buildBaseSelectMenuRow } = require("../utils/menuSetconfig");
const { construireEcranLog } = require("../utils/logEcran");
const { delaiInactiviteJours, decrireDelai, construireSelectDelai } = require("../utils/twitchInactivite");
const { construireConfigSaviezVous } = require("../utils/saviezVous");
const { chargerBoutique } = require("../utils/boutique");
const { vuePanneauBoutique } = require("../utils/boutiqueAdmin");
const { vueSalonRoles } = require("../interactions/salonRoles");
const { construireVueDaily } = require("../interactions/daily");
const { construireVueFalconix } = require("../interactions/falconix");
const { falconixActifPour } = require("../utils/falconixServeur");
const { COULEUR_SETCONFIG, estDefini, ligneStatut, boutonSalon, boutonEnvoyer, boutonReinitialiser } = require("../utils/ecranSetconfig");

// Écran Twitch de /setconfig. Exporté : le choix du délai sans live le redessine.
function construireVueTwitch(serverConfig) {
  const salonDefini = estDefini(serverConfig.TwitchChannelName);
  const roleDefini = estDefini(serverConfig.TwitchRoleName);
  const embedTwitch = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration 𝐓witch丨`")
    .setDescription(
      [
        "🎥丨**𝐋e projecteur braqué sur tes streamers !**",
        "",
        "- **𝐔n live ?** 𝐓out le serveur est prévenu 🔔",
        "- **𝐑ôle streamer ?** 𝐀ttribué pendant le live 🎮",
        "- **𝐏lus de viewers ?** 𝐂lairement oui 📈",
        "",
        ligneStatut("📌", "𝐒alon actuel", serverConfig.TwitchChannelName),
        ligneStatut("🎭", "𝐑ôle streamer", serverConfig.TwitchRoleName),
        ligneStatut("⏳", "𝐃élai du message de live", decrireDelai(delaiInactiviteJours(serverConfig))),
      ].join("\n")
    )
    .setThumbnail("https://i.postimg.cc/63xsHQJW/image-2026-01-04-221014147.png")
    .setColor(COULEUR_SETCONFIG);

  const rowTwitch = new ActionRowBuilder().addComponents(
    boutonSalon("TWITCH_BUTTON", salonDefini),
    new ButtonBuilder().setCustomId("TWITCH_LISTE").setEmoji("📅").setLabel("𝐋iste 𝐒treamers").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("TWITCH_ROLE").setEmoji("👮‍♂️").setLabel("𝐒treamer 𝐑ôle").setStyle(ButtonStyle.Primary),
    boutonReinitialiser("TWITCH_DESAC", !salonDefini && !roleDefini),
  );

  return {
    embeds: [embedTwitch],
    components: [rowTwitch, construireSelectDelai(serverConfig), buildBaseSelectMenuRow("after")],
  };
}

module.exports = {
  name: "setConfigCustomID",
  construireVueTwitch,
  async execute(interaction) {
    if (!interaction.isStringSelectMenu()) return;
    if (interaction.customId !== "setConfigCustomID") return;

    const serverID = interaction.guild.id;
    const serverConfig = await ServerConfig.findOne({ serverID });
    const selectedOption = interaction.values[0];

    switch (selectedOption) {

      /* ========= LOG ========= */
      case "LOG": {
        return interaction.update(
          construireEcranLog({
            logChannelID: serverConfig.logChannelID,
            logChannelName: serverConfig.logChannelName,
            journauxDesactives: serverConfig.journauxDesactives,
          })
        );
      }

      /* ========= TWITCH ========= */
      case "TWITCH": {
        return interaction.update(construireVueTwitch(serverConfig));
      }

      /* ========= REGLEMENT ========= */
      case "REGLEMENT": {
        const salonDefini = estDefini(serverConfig.reglementChannelName);
        const roleDefini = estDefini(serverConfig.roleReglementName);

        const embedReglement = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration 𝐑èglement丨`")
          .setDescription(
            [
              "📜丨**𝐋a loi sacrée du serveur (promis, c’est pas si chiant)**",
              "",
              "- **𝐋es règles ?** 𝐏our que tout le monde joue fair-play ⚖️",
              "- **𝐔n clic, une validation** et c’est réglé ✔️",
              "- **𝐑ôle automatique ?** 𝐎ui, pour les bons élèves 😇",
              "",
              ligneStatut("📌", "𝐒alon actuel", serverConfig.reglementChannelName),
              ligneStatut("🎭", "𝐑ôle donné", serverConfig.roleReglementName),
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/c49Vphyw/Capture.png")
          .setColor(COULEUR_SETCONFIG);

        const rowReglement = new ActionRowBuilder().addComponents(
          boutonEnvoyer("REGL_PUSH", salonDefini),
          boutonSalon("REGL_BUTTON", salonDefini),
          new ButtonBuilder()
            .setCustomId("REGL_ROLE")
            .setEmoji("🕵")
            .setLabel("𝐌odifier 𝐑ôle")
            .setStyle(ButtonStyle.Primary),
          boutonReinitialiser("REGL_DESAC", !salonDefini && !roleDefini),
        );

        return interaction.update({
          embeds: [embedReglement],
          components: [rowReglement, buildBaseSelectMenuRow("after")]
        });
      }

      /* ========= BINGO ========= */
      case "BINGO": {
        // Écran Bingo complet (état, indices, réglages, rôle, dernières manches) : voir utils/bingoEcran.js.
        const bingoDoc = await Bingo.findOne({ serverID }).lean();
        return interaction.update(construireEcranBingo({ serverConfig, bingoDoc }));
      }

      /* ========= SAVIEZ-VOUS ========= */
      case "SAVIEZVOUS": {
        // Nom du salon lu dans le cache seulement si la configuration ne le contient pas encore.
        const nomSalonConnu =
          serverConfig?.saviezVousChannelID && !serverConfig.saviezVousChannelName
            ? interaction.guild.channels.cache.get(serverConfig.saviezVousChannelID)?.name
            : undefined;
        const { embed, boutons } = construireConfigSaviezVous(serverConfig, nomSalonConnu);
        return interaction.update({ embeds: [embed], components: [boutons, buildBaseSelectMenuRow("after")] });
      }

      /* ========= BOUTIQUE ========= */
      case "BOUTIQUE": {
        const boutique = await chargerBoutique(serverID);
        // Falconix coupés sur ce serveur : la boutique est fermée aux membres, le panneau le signale.
        const note = falconixActifPour(serverConfig) ? null : "🪙 Les Falconix sont désactivés sur ce serveur : la boutique est fermée aux membres (section Falconix).";
        return interaction.update(vuePanneauBoutique(boutique, { note }));
      }

      /* ========= FALCONIX ========= */
      case "FALCONIX": {
        return interaction.update(construireVueFalconix(serverConfig));
      }

      case "TICKET": {
        const salonDefini = estDefini(serverConfig.ticketChannelName);
        const roleDefini = estDefini(serverConfig.ticketAdminRoleName);
        const embedTicket = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration 𝐓icket丨`")
          .setDescription(
            [
              "🎫丨**𝐋e service après-vente du serveur !**",
              "",
              "- **𝐔n souci ?** 𝐎uvre un ticket 🆘",
              "- **𝐒alon privé ?** 𝐌odos only 👮",
              "- **𝐓out est tracé**, rien ne se perd",
              "- **𝐓icket vide ?** 𝐀vertissement à 10 min, fermeture à 15 min sans message de l'auteur 🧹",
              "",
              ligneStatut("📌", "𝐒alon actuel", serverConfig.ticketChannelName),
              ligneStatut("👮", "𝐑ôle admin", serverConfig.ticketAdminRoleName),
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/MGxXhz8j/dddd.png")
          .setColor(COULEUR_SETCONFIG);

        const rowTicket = new ActionRowBuilder().addComponents(
          boutonEnvoyer("TICKET_PUSH", salonDefini),
          boutonSalon("TICKET_BUTTON", salonDefini),
          new ButtonBuilder().setCustomId("TICKET_ROLE").setEmoji("👮‍♂️").setLabel("𝐀dministrateur 𝐑ôle").setStyle(ButtonStyle.Primary),
          boutonReinitialiser("TICKET_DESAC", !salonDefini && !roleDefini),
        );

        return interaction.update({ embeds: [embedTicket], components: [rowTicket, buildBaseSelectMenuRow("after")] });
      }

      case "ROLES": {
        const embedRoles = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration des 𝐑ôles pour niveaux丨`")
          .setDescription(
            [
              "🧪丨**𝐋a progression visible, niveau par niveau !**",
              "",
              "- **𝐌ontée en niveau ?** 𝐑ôle automatique 👑",
              "- **𝐏aliers clés ?** 1, 2, 5, 10… 15… jusqu’à 50 !",
              "- **𝐏restige ?** 𝐎ui -> 10, on aime quand ça brille ✨",
              "",
              "◟ 𝐔tilise **Liste** pour voir ou modifier les rôles de chaque prestige",
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/XqTYxb8N/dddqq.png")
          .setColor(COULEUR_SETCONFIG);

        // Pas de « Réinitialiser » ici : aucun gestionnaire ne le traitait, et les rôles se gèrent dans « Liste ».
        const rowRoles = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("ROLE_LISTE").setEmoji("📅").setLabel("𝐋iste").setStyle(ButtonStyle.Secondary),
        );

        return interaction.update({ embeds: [embedRoles], components: [rowRoles, buildBaseSelectMenuRow("after")] });
      }

      case "DAILY": {
        return interaction.update(construireVueDaily(serverConfig));
      }

      case "SUGGESTION": {
        const salonDefini = estDefini(serverConfig.suggestionsChannelName);
        const embedSuggestion = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration 𝐒uggestions丨`")
          .setDescription(
            [
              "💡丨**𝐋e laboratoire d’idées du serveur !**",
              "",
              "- **𝐔ne idée géniale ?** 𝐁alance-la ici 🧠",
              "- **𝐔n message = une suggestion** (magie ✨)",
              "- **𝐕otes & réactions ?** 𝐓out est prêt !",
              "",
              ligneStatut("📌", "𝐒alon actuel", serverConfig.suggestionsChannelName),
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/HLZc5FfM/qsdqsd.png")
          .setColor(COULEUR_SETCONFIG);

        const rowSuggestion = new ActionRowBuilder().addComponents(
          boutonSalon("IDEE_BUTTON", salonDefini),
          boutonReinitialiser("SUGG_DESAC", !salonDefini),
        );

        return interaction.update({ embeds: [embedSuggestion], components: [rowSuggestion, buildBaseSelectMenuRow("after")] });
      }

      case "IMPLICATION": {
        const salonDefini = estDefini(serverConfig.implicationsChannelName);
        const embedImplication = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration 𝐈mplications丨`")
          .setDescription(
            [
              "🏆丨**𝐋e tableau d’honneur du serveur !**",
              "",
              "- **𝐍ouveau niveau ?** 𝐓out le monde est au courant 🎉",
              "- **𝐅lex discret ?** 𝐈ci, on félicite proprement 😌",
              "- **𝐌otivation ?** 𝐑ien de mieux qu’un petit message public !",
              "",
              ligneStatut("📌", "𝐒alon actuel", serverConfig.implicationsChannelName),
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/2STVRPjc/qsd.png")
          .setColor(COULEUR_SETCONFIG);

        const rowImplication = new ActionRowBuilder().addComponents(
          boutonSalon("IMPLICATION_BUTTON", salonDefini),
          boutonReinitialiser("IMPLICATION_DESAC", !salonDefini),
        );

        return interaction.update({ embeds: [embedImplication], components: [rowImplication, buildBaseSelectMenuRow("after")] });
      }

      case "WELCOME": {
        const salonDefini = estDefini(serverConfig.welcomeChannelName);
        const roleDefini = estDefini(serverConfig.roleWelcomeName);
        const embedWelcome = new EmbedBuilder()
          .setTitle("`丨𝐂onfiguration 𝐖elcome丨`")
          .setDescription(
            [
              "👋丨**𝐋e tapis rouge pour les nouveaux arrivants !**",
              "",
              "- **𝐍ouveau membre ?** 𝐀ccueil chaleureux garanti ✨",
              "- **𝐑ôle automatique ?** 𝐎ui, oui, on s’en occupe 🤝",
              "- **𝐏remière impression ?** 𝐀utant qu’elle soit bonne !",
              "",
              ligneStatut("📌", "𝐒alon actuel", serverConfig.welcomeChannelName),
              ligneStatut("🎭", "𝐑ôle donné", serverConfig.roleWelcomeName),
            ].join("\n")
          )
          .setThumbnail("https://i.postimg.cc/gkXwhMDY/Capturefqdsfsdq.png")
          .setColor(COULEUR_SETCONFIG);

        const rowWelcome = new ActionRowBuilder().addComponents(
          boutonSalon("WELCOME_BUTTON", salonDefini),
          new ButtonBuilder().setCustomId("WELCOME_ROLE").setEmoji("🕵").setLabel("𝐌odifier 𝐑ôle").setStyle(ButtonStyle.Primary),
          boutonReinitialiser("WELCOME_DESAC", !salonDefini && !roleDefini),
        );

        return interaction.update({ embeds: [embedWelcome], components: [rowWelcome, buildBaseSelectMenuRow("after")] });
      }

      case "ROLECHANNEL":
        return interaction.update(await vueSalonRoles(interaction.guild));

      default:
        return interaction.update({ components: [buildBaseSelectMenuRow("after")] });
    }
  },
};
