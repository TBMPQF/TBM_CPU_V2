const {
  ActionRowBuilder,
  ButtonBuilder,
  EmbedBuilder,
  ChannelType,
  ButtonStyle,
  StringSelectMenuBuilder,
  MessageFlags
} = require("discord.js");
const mongoose = require("mongoose");
const config = require("../config");
const interactionSetConfig = require("./interactionsetconfig");
const ServerConfig = require("../models/serverConfig");
const { updateConfigEmbed } = require("../utils/updateconfigEmbed");
const { buildBaseSelectMenuRow } = require("../utils/menuSetconfig");
const { assurerFilErreurs } = require("../utils/filErreurs");
const {
  ouvrirChoixSalonSaviezVous,
  enregistrerSalonSaviezVous,
  envoyerSaviezVousMaintenant,
  reinitialiserSaviezVous,
} = require("../utils/saviezVous");

const { signalerErreur } = require("../utils/erreursInteraction");
const { gererBoutique } = require("../utils/boutique");
const { gererBoutiqueAdmin } = require("../utils/boutiqueAdmin");
const { reinitialiserMenu } = require("../utils/menuReset");
const {
  ouvrirChoixPrestige,
  afficherPrestige,
  ouvrirVueRoles,
  choisirNiveauRoles,
  enregistrerRoleNiveau,
} = require("../utils/menuRoles");
const { gererApexStats } = require("../interactions/apexStats");
const { gererSalonRoles } = require("../interactions/salonRoles");
const { demanderSalonBienvenue, enregistrerSalonBienvenue, demanderSalonImplications, enregistrerSalonImplications, demanderSalonIdees, enregistrerSalonIdees, demanderSalonAnnonces, enregistrerSalonAnnonces, demanderRoleBienvenue, enregistrerRoleBienvenue, demanderRoleReglement, enregistrerRoleReglement } = require("../interactions/reglages");
const { ouvrirRaisonUnmute, unmuteAvecRaison, PREFIXE_UNMUTE } = require("../interactions/unmute");
const { choisirSanction, appliquerSanction, PREFIXE_TYPE_SANCTION, PREFIXE_RAISON_SANCTION } = require("../interactions/sanctions");
const { creerConcours, participerConcours, relancerTirage } = require("../interactions/concours");
const { creerSondage, voterSondage, PREFIXE_VOTE } = require("../interactions/sondage");
const { enregistrerAnniversaire, supprimerAnniversaire } = require("../interactions/anniversaire");
const { creerSession, repondreSession, annulerSession, PREFIXE_REPONSE, ID_ANNULER } = require("../interactions/session");
const { gererActionSuggestion, reinitialiserSalonSuggestions } = require("../interactions/suggestions");
const { choisirSalonBingo, activerBingo, desactiverBingo, reinitialiserBingo, enregistrerSalonBingo } = require("../interactions/bingo");
const { CANCEL_PREFIX, handleCancelSearch, rechercherApex, rechercherCod, ouvrirVocalApex, ouvrirVocalCod } = require("../interactions/recherche");
const { ouvrirTicketDepuisMenu, ouvrirTicketAncienPanneau, demanderSuppressionTicket, supprimerSalonTicket, basculerVerrouTicket, prendreTicket, demanderSalonTickets, publierPanneauTicket, demanderRoleTickets, reinitialiserTickets, enregistrerSalonTickets, enregistrerRoleTickets } = require("../interactions/tickets");
const { demanderSalonTwitch, afficherListeStreamers, demanderAjoutStreamer, demanderRetraitStreamer, demanderRoleTwitch, reinitialiserTwitch, choisirDelaiInactivite, enregistrerSalonTwitch, recevoirPseudoStreamer, enregistrerStreamer, retirerStreamer, enregistrerRoleTwitch } = require("../interactions/twitch");
const { reclamerDailyXP, ouvrirRecuperationDaily, payerRecuperationCarriere, payerRecuperationFalconix, annulerRecuperationDaily, demanderSalonDaily, publierPanneauDaily, reinitialiserDaily, enregistrerSalonDaily } = require("../interactions/daily");

mongoose.connect(config.mongourl, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

module.exports = {
  name: "interactionCreate",
  async execute(interaction, bot) {
    try {
      await traiterInteraction(interaction, bot);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "interactionCreate" });
    }
  },
};

// Traitement d'une interaction. Une erreur non gérée ici est signalée à la personne qui a cliqué, et journalisée.
async function traiterInteraction(interaction, bot) {
    // Boutique : bouton de /rank, achats des membres et réglages de /setconfig
    if (interaction.customId?.startsWith("BOUTIQUE_")) {
      return interaction.customId.startsWith("BOUTIQUE_ADMIN_")
        ? gererBoutiqueAdmin(interaction)
        : gererBoutique(interaction, bot);
    }

    // Salon des rôles : panneau public, choix des membres et réglages de /setconfig
    if (await gererSalonRoles(interaction)) return;


    if (await gererActionSuggestion(interaction)) return;

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("ROLE_MODIFY_SELECT_")) {
      return choisirNiveauRoles(interaction);
    }
    if (interaction.isRoleSelectMenu() && interaction.customId.startsWith("ROLE_PICK_")) {
      return enregistrerRoleNiveau(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith("ROLE_BACK_")) {
      return ouvrirVueRoles(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith("MODIFY_")) {
      return ouvrirVueRoles(interaction);
    }

      else {
      
    // Bouton Daily, pour récupérer son bonus quotidien.
    if (interaction.customId === "DAILYXP") return reclamerDailyXP(interaction, bot);

    if (interaction.customId === "RECUPDAILY_BUTTON") return ouvrirRecuperationDaily(interaction);
    if (interaction.customId === "CONFIRM_RECUPDAILY_CAREER") return payerRecuperationCarriere(interaction);
    if (interaction.customId === "CONFIRM_RECUPDAILY_FALCONIX") return payerRecuperationFalconix(interaction);
    if (interaction.customId === "CANCEL_RECUPDAILY_BUTTON") return annulerRecuperationDaily(interaction);

    // Menu déroulant « Ouvrir un ticket » : la catégorie choisie est notée dans le ticket
    if (interaction.isStringSelectMenu() && interaction.customId === "TICKET_SELECT") return ouvrirTicketDepuisMenu(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "WELCOME_SALON_SELECT") return enregistrerSalonBienvenue(interaction);
    if (interaction.isRoleSelectMenu() && interaction.customId === "WELCOME_ROLE_SELECT") return enregistrerRoleBienvenue(interaction);
    if (interaction.isRoleSelectMenu() && interaction.customId === "REGL_ROLE_SELECT") return enregistrerRoleReglement(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "IMPLICATION_SALON_SELECT") return enregistrerSalonImplications(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "IDEE_SALON_SELECT") return enregistrerSalonIdees(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "ANNONCE_SALON_SELECT") return enregistrerSalonAnnonces(interaction);

    // Saisies par menus et formulaires (réglages /setconfig) : salon, rôle, membre ou choix dans une liste.
    if (interaction.isChannelSelectMenu() && interaction.customId === "DAILY_SALON_SELECT") return enregistrerSalonDaily(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "TICKET_SALON_SELECT") return enregistrerSalonTickets(interaction);
    if (interaction.isRoleSelectMenu() && interaction.customId === "TICKET_ROLE_SELECT") return enregistrerRoleTickets(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId === "TWITCH_SALON_SELECT") return enregistrerSalonTwitch(interaction);
    if (interaction.isRoleSelectMenu() && interaction.customId === "TWITCH_ROLE_SELECT") return enregistrerRoleTwitch(interaction);
    if (interaction.isModalSubmit() && interaction.customId === "TWITCH_AJOUT_MODAL") return recevoirPseudoStreamer(interaction);
    if (interaction.isUserSelectMenu() && interaction.customId.startsWith("TWITCH_MEMBRE_SELECT_")) return enregistrerStreamer(interaction);
    if (interaction.isStringSelectMenu() && interaction.customId === "TWITCH_RETRAIT_SELECT") return retirerStreamer(interaction);
    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith("BINGO_SALON_SELECT_")) return enregistrerSalonBingo(interaction);

    // SelectMenu pour le channel rôle, sélecteur de jeux.
    if (interaction.isStringSelectMenu()) {
      const member = interaction.member;

      if (interaction.customId === "RoleCustomID") {
        let choice = interaction.values[0];
        reinitialiserMenu(interaction); // le menu du panneau revient à sa version de base
        interaction.deferReply({ flags: MessageFlags.Ephemeral }).then(() => {
          if (choice == "APEX") {
            const roleID = "811662603713511425";
            handleRole(interaction, member, roleID, "Apex Legends");
          } else if (choice == "NEWORLD") {
            const roleID = "907320710559576105";
            handleRole(interaction, member, roleID, "New World");
          } else if (choice == "PALWORLD") {
            const roleID = "1078754580113920020";
            handleRole(interaction, member, roleID, "Palworld");
          } else if (choice == "CALLOF") {
            const roleID = "813800188317663254";
            handleRole(interaction, member, roleID, "Call of Duty");
          } else if (choice == "ROCKET") {
            const roleID = "811663563558092841";
            handleRole(interaction, member, roleID, "Rocket League");
          } else if (choice == "MINECRAFT") {
            const roleID = "811663653140168741";
            handleRole(interaction, member, roleID, "Minecraft");
          } else if (choice == "DISCORDJS") {
            const roleID = "1185978943745040384";
            handleRole(interaction, member, roleID, "Discord JS");
          } 
        });
      } else if (interaction.customId === interactionSetConfig.name) {
        interactionSetConfig.execute(interaction).catch((erreur) => signalerErreur(interaction, erreur, { contexte: "/setconfig" }));
      }
    }

    // Unmute quelqu'un avec le bouton sur le message des logs
    if (interaction.customId === "UNMUTE") return ouvrirRaisonUnmute(interaction);
    if (interaction.isModalSubmit() && interaction.customId.startsWith(PREFIXE_UNMUTE)) return unmuteAvecRaison(interaction);

    // Sanctions : le menu choisit la sanction, la fenêtre demande la raison
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith(PREFIXE_TYPE_SANCTION)) return choisirSanction(interaction);
    if (interaction.isModalSubmit() && interaction.customId.startsWith(PREFIXE_RAISON_SANCTION)) return appliquerSanction(interaction);

    // Concours : formulaire en modale, participation par bouton, relance du tirage par un modérateur
    if (interaction.isModalSubmit() && interaction.customId === "CONCOURS_CREER_MODAL") return creerConcours(interaction);
    if (interaction.isButton() && interaction.customId === "CONCOURS_PARTICIPER") return participerConcours(interaction);
    if (interaction.isButton() && interaction.customId === "CONCOURS_RELANCER") return relancerTirage(interaction);

    // Sondages : formulaire en modale, vote par bouton (une réponse par bouton)
    if (interaction.isModalSubmit() && interaction.customId === "SONDAGE_CREER_MODAL") return creerSondage(interaction);
    if (interaction.isButton() && interaction.customId.startsWith(PREFIXE_VOTE)) return voterSondage(interaction);

    // Anniversaires : date saisie en fenêtre, suppression par bouton
    if (interaction.isModalSubmit() && interaction.customId === "ANNIVERSAIRE_MODAL") return enregistrerAnniversaire(interaction);
    if (interaction.isButton() && interaction.customId === "ANNIVERSAIRE_SUPPRIMER") return supprimerAnniversaire(interaction);

    // Sessions planifiées : formulaire en modale, réponses par bouton et annulation
    if (interaction.isModalSubmit() && interaction.customId === "SESSION_CREER_MODAL") return creerSession(interaction);
    if (interaction.isButton() && interaction.customId.startsWith(PREFIXE_REPONSE)) return repondreSession(interaction);
    if (interaction.isButton() && interaction.customId === ID_ANNULER) return annulerSession(interaction);

    // Gérer les rôles des utilisateurs
    async function handleRole(interaction, member, roleID, roleName) {
      if (member.roles.cache.some((role) => role.id == roleID)) {
        await member.roles.remove(roleID);
        interaction.editReply({
          content: `丨𝐓on rôle \`${roleName}\` a été supprimé.`,
        });
      } else {
        await member.roles.add(roleID);
        interaction.editReply({
          content: `丨𝐓u as récupéré le rôle \`${roleName}\`.`,
        });
      }
    }

    // Validation règlement avec rôle
    

    //Bouton pour Ticket (anciens panneaux) : même ouverture que le menu déroulant.
    if (interaction.customId === "CREATE_CHANNEL") return ouvrirTicketAncienPanneau(interaction);
    if (interaction.customId === "DELETE_TICKET") return demanderSuppressionTicket(interaction);
    if (interaction.customId === "VALID_DELETE") return supprimerSalonTicket(interaction);
    if (interaction.customId === "TICKET_LOCK") return basculerVerrouTicket(interaction);
    if (interaction.customId === "TICKET_CLAIM") return prendreTicket(interaction);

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

    //Gestion du SetConfig
    if (interaction.customId === "LOG_BUTTON") { // Bouton pour ajouter/modifier le salon des logs
      const textChannels = interaction.guild.channels.cache
        .filter(c => c.type === ChannelType.GuildText)
        .map(c => ({
          label: c.name,
          value: c.id
        }))
        .slice(0, 25);

      if (!textChannels.length) return;

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("LOG_SELECT_CHANNEL")
        .setPlaceholder("丨𝐒électionne le salon des logs")
        .addOptions(textChannels);

      const selectRow = new ActionRowBuilder().addComponents(selectMenu);

      const disabledRows = disableComponents(interaction.message.components);
      const buttonsRow = disabledRows[0];

      await interaction.update({
        components: [buttonsRow, selectRow]
      });
    }
    if (interaction.customId === "LOG_DESAC") { // Bouton pour réinitialiser le salon des logs
      function buildConfigComponents(hasLogChannel = false) {
        const logButton = new ButtonBuilder()
          .setCustomId("LOG_BUTTON")
          .setEmoji(hasLogChannel ? "📝" : "➕")
          .setLabel(hasLogChannel ? "𝐌odifier 𝐒alon" : "𝐀jouter 𝐒alon")
          .setStyle(hasLogChannel ? ButtonStyle.Primary : ButtonStyle.Primary);

        const resetButton = new ButtonBuilder()
          .setCustomId("LOG_DESAC")
          .setEmoji("❌")
          .setLabel("𝐑éinitialiser")
          .setStyle(ButtonStyle.Danger)
          .setDisabled(!hasLogChannel);

        const buttonsRow = new ActionRowBuilder().addComponents(
          logButton,
          resetButton
        );

        const mainSelectMenuRow = buildBaseSelectMenuRow("after");

        return [buttonsRow, mainSelectMenuRow];
      }
      await ServerConfig.findOneAndUpdate(
        { serverID: interaction.guild.id },
        {
          logChannelID: null,
          logChannelName: "𝐍on défini"
        }
      );

      await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", buildConfigComponents(false));
    }
    if (interaction.customId === "LOG_SELECT_CHANNEL") { // Sélection du salon des logs dans le menu déroulant
      function buildConfigComponents(hasLogChannel = false) {
        const logButton = new ButtonBuilder()
          .setCustomId("LOG_BUTTON")
          .setEmoji(hasLogChannel ? "📝" : "➕")
          .setLabel(hasLogChannel ? "丨𝐌odifier 𝐒alon" : "丨𝐀jouter 𝐒alon")
          .setStyle(hasLogChannel ? ButtonStyle.Primary : ButtonStyle.Primary);

        const resetButton = new ButtonBuilder()
          .setCustomId("LOG_DESAC")
          .setEmoji("❌")
          .setLabel("丨𝐑éinitialiser")
          .setStyle(ButtonStyle.Danger)
          .setDisabled(!hasLogChannel);

        const buttonsRow = new ActionRowBuilder().addComponents(
          logButton,
          resetButton
        );

        const mainSelectMenuRow = buildBaseSelectMenuRow("after");

        return [buttonsRow, mainSelectMenuRow];
      }
      const channelId = interaction.values[0];
      const channel = interaction.guild.channels.cache.get(channelId);
      if (!channel) return updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", buildConfigComponents(false));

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

      await updateConfigEmbed(interaction, "𝐒alon actuel", channel.name, buildConfigComponents(!!serverConfig?.logChannelID));
    }

    // Saviez-vous : boutons et menus de l'écran /setconfig
    if (interaction.customId === "SAVIEZVOUS_BUTTON") { // Bouton pour ajouter/modifier le salon du saviez-vous
      return ouvrirChoixSalonSaviezVous(interaction);
    }
    if (interaction.customId === "SAVIEZVOUS_SELECT_CHANNEL") { // Sélection du salon du saviez-vous
      return enregistrerSalonSaviezVous(interaction);
    }
    if (interaction.customId === "SAVIEZVOUS_PUSH") { // Bouton « Envoyer » : publie un fait tout de suite
      return envoyerSaviezVousMaintenant(interaction);
    }
    if (interaction.customId === "SAVIEZVOUS_DESAC") { // Bouton pour réinitialiser le saviez-vous
      return reinitialiserSaviezVous(interaction);
    }
    if (interaction.customId === "REGL_BUTTON") { // Bouton pour ajouter/modifier le salon du règlement
      const textChannels = interaction.guild.channels.cache
        .filter(c => c.type === ChannelType.GuildText)
        .map(c => ({
          label: c.name,
          value: c.id
        }))
        .slice(0, 25);

      if (!textChannels.length) return;

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("REGL_SELECT_CHANNEL")
        .setPlaceholder("丨𝐒électionne le salon du règlement")
        .addOptions(textChannels);

      const selectRow = new ActionRowBuilder().addComponents(selectMenu);

      const disabledRows = disableComponents(interaction.message.components);
      const buttonsRow = disabledRows[0];

      await interaction.update({
        components: [buttonsRow, selectRow]
      });
    }
    if (interaction.customId === "REGL_SELECT_CHANNEL") { // Sélection du salon du règlement
      function buildConfigComponents(hasReglChannel = false) {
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

      const channelId = interaction.values[0];
      const channel = interaction.guild.channels.cache.get(channelId);
      if (!channel) return updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", buildConfigComponents(false));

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

      await updateConfigEmbed(interaction, "𝐒alon actuel", channel.name, buildConfigComponents(!!serverConfig?.reglementChannelID));
    }
    if (interaction.customId === "REGL_PUSH") { 
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const serverConfig = await ServerConfig.findOne({
        serverID: interaction.guild.id,
      });
      if (!serverConfig?.reglementChannelID) {
        return interaction.editReply({
          content: "Aucun salon de 𝐑èglement n'est configuré pour ce serveur. Veuillez en __configurer__ un en sélectionnant `Modifier Salons`.",
        });
      }
      if (!serverConfig.roleReglementID) {
        return interaction.editReply({
          content: "Aucun **rôle règlement** n'est configuré. Configure-le d'abord dans `Modifier Salons/Rôles`, sinon la validation ne fonctionnera pas.",
        });
      }

      // Le délai de 3 jours avant retrait automatique n'existe que sur le serveur TBM : seul ce serveur l'annonce.
      const delaiConformite = interaction.guild.id === "716810235985133568"
        ? "\n\n:hourglass_flowing_sand:`丨𝐃élai :`\nTu as **3 jours** pour valider le règlement et choisir au moins un rôle de jeu. Passé ce délai, tu seras retiré du serveur (tu pourras revenir avec une invitation)."
        : "";

      const Reglementembed = new EmbedBuilder()
        .setColor("#b3c7ff")
        .setTitle(
          `*_~𝐑èglement de la ${interaction.guild.name} pour votre bonne formation~_*`
        )
        .setDescription(
          `\n**Merci de bien vouloir lire toutes les règles et de les respecter !**\n\n:wave:\`丨𝐁ienvenue :\` \nTout d'abord, bienvenue parmi nous ! Lis et valide le règlement, puis choisis tes rôles dans le salon \`Rôles\`. Si tu es streamer, ouvre un ticket pour que le staff t'ajoute à la liste des streamers : tes lives seront annoncés sur le serveur ! Pour toute demande, information ou signalement, ouvre un ticket dans le \`salon prévu à cet effet\` : un modérateur se fera un plaisir de te répondre.\n\n:rotating_light:\`丨𝐌entions :\`\nÉvite les mentions inutiles et \`réfléchis\` avant de poser une question : tu n'es pas seul, et la réponse a souvent déjà été donnée. Tu encours une \`exclusion\` et/ou un \`bannissement\` avec sursis.\n\n:warning:\`丨𝐏ublicités :\`\nToute publicité \`non autorisée\` par un membre du staff est \`strictement interdite\` sur le serveur, comme en message privé. Tu encours une \`exclusion\` et/ou un \`bannissement\` avec sursis.\n\n:underage:\`丨𝐍SFW :\`\nLe NSFW, le NSFL et le contenu malsain ne sont \`pas autorisés\` sur le serveur. Tu encours un \`bannissement\` !\n\n:flag_fr:\`丨𝐅rançais :\`\nLa communauté est \`francophone\` : écris uniquement en français, pour que chacun puisse te comprendre. Tu t'exposes à des sanctions si les avertissements répétés restent sans effet.${delaiConformite}`
        )
        .setThumbnail(interaction.guild.iconURL())
        .setFooter({
          text: `𝐂ordialement l'équipe ${interaction.guild.name}`,
          iconURL: interaction.guild.iconURL(),
        });

      const rowValidRegl = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("VALID_REGL")
          .setLabel("📝丨𝐕alider le 𝐑èglement丨📝")
          .setStyle(ButtonStyle.Success)
      );
      const salon = await bot.channels.fetch(serverConfig.reglementChannelID).catch(() => null);
      if (!salon) {
        return interaction.editReply({ content: "😵丨Le salon du 𝐑èglement est introuvable. Reconfigure-le dans `Modifier Salons`." });
      }
      try {
        await salon.send({ embeds: [Reglementembed], components: [rowValidRegl] });
      } catch (erreur) {
        console.error("[REGLEMENT] Publication impossible :", erreur.message);
        return interaction.editReply({ content: "😵丨Je n'ai pas pu publier le règlement dans ce salon. Vérifie mes permissions dedans." });
      }
      return interaction.editReply({ content: `🤘丨Le règlement est publié dans ${salon}.` });
    }
    if (interaction.customId === "VALID_REGL") {
      const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
      if (!serverConfig?.roleReglementID) {
        return interaction.reply({
          content: "Aucun **rôle règlement** n’est configuré. Configure-le d’abord dans `Modifier Salons/Rôles`.",
          flags: MessageFlags.Ephemeral,
        });
      }

      const member = interaction.member;
      const role = interaction.guild.roles.cache.get(serverConfig.roleReglementID);
      if (!role) {
        return interaction.reply({ content: "Le rôle configuré n’existe plus.", flags: MessageFlags.Ephemeral });
      }

      if (member.roles.cache.has(role.id)) {
        return interaction.reply({ content: "Tu as déjà validé le règlement. Quelque chose à te reprocher ?", flags: MessageFlags.Ephemeral });
      }

      try {
        await member.roles.add(role);
      } catch (erreur) {
        console.error("[REGLEMENT] Attribution du rôle impossible :", erreur.message);
        return interaction.reply({ content: "😵丨Je n'ai pas pu t'attribuer le rôle. Préviens un modérateur.", flags: MessageFlags.Ephemeral });
      }
      await interaction.reply({ content: "✅ Règlement validé. Bienvenue !", flags: MessageFlags.Ephemeral });
    }
    if (interaction.customId === "REGL_DESAC") { // Bouton pour réinitialiser le règlement

      function buildConfigComponents(hasReglChannel = false) {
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

      await ServerConfig.findOneAndUpdate(
        { serverID: interaction.guild.id },
        {
          reglementChannelID: null,
          reglementChannelName: "𝐍on défini",
          roleReglementID: null,
          roleReglementName: null
        }
      );

      await updateConfigEmbed(interaction, "𝐒alon actuel", "𝐍on défini", buildConfigComponents(false));
    }




    if (interaction.customId === "ROLE_LISTE") {
      return ouvrirChoixPrestige(interaction);
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "SELECT_PRESTIGE_ROLE") {
      return afficherPrestige(interaction);
    }
    if (interaction.customId === "WELCOME_BUTTON") return demanderSalonBienvenue(interaction);
    if (interaction.customId === "REGL_ROLE") return demanderRoleReglement(interaction);
    if (interaction.customId === "WELCOME_ROLE") return demanderRoleBienvenue(interaction);
    if (interaction.customId === "IMPLICATION_BUTTON") return demanderSalonImplications(interaction);
    if (interaction.customId === "DAILY_BUTTON") return demanderSalonDaily(interaction);
    if (interaction.customId === "DAILY_PUSH") return publierPanneauDaily(interaction, bot);
    if (interaction.customId === "IDEE_BUTTON") return demanderSalonIdees(interaction);
    if (interaction.customId === "TICKET_BUTTON") return demanderSalonTickets(interaction);
    if (interaction.customId === "TICKET_PUSH") return publierPanneauTicket(interaction, bot);
    if (interaction.customId === "TICKET_ROLE") return demanderRoleTickets(interaction);
    if (interaction.customId === "BINGO_BUTTON") return choisirSalonBingo(interaction);
    if (interaction.customId === "BINGO_PUSH") return activerBingo(interaction);
    if (interaction.customId === "BINGO_DISABLE") return desactiverBingo(interaction);
    if (interaction.customId === "TWITCH_BUTTON") return demanderSalonTwitch(interaction);
    if (interaction.customId === "TWITCH_LISTE") return afficherListeStreamers(interaction);
    if (interaction.customId === "TWITCH_ADD_STREAMER") return demanderAjoutStreamer(interaction);
    if (interaction.customId === "TWITCH_REMOVE_STREAMER") return demanderRetraitStreamer(interaction);
    if (interaction.customId === "TWITCH_ROLE") return demanderRoleTwitch(interaction);
    if (interaction.customId === "ANNONCE_BUTTON") return demanderSalonAnnonces(interaction);
  
    //Bouton suppresion de données dans la bdd pour la réinitialisé
    if (interaction.customId === "ANNONCE_DESAC") {
      const serverID = interaction.guild.id;
      const serverConfig = await ServerConfig.findOne({ serverID: serverID });
  
      if (!serverConfig) {
          return interaction.reply({ content: "❌丨Configuration du serveur introuvable.", flags: MessageFlags.Ephemeral });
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
    if (interaction.customId === "TWITCH_DESAC") return reinitialiserTwitch(interaction);
    // Délai sans live (Twitch, /setconfig) : le choix enregistré redessine l'écran Twitch
    if (interaction.isStringSelectMenu() && interaction.customId === "TWITCH_DELAI") return choisirDelaiInactivite(interaction);
    if (interaction.customId === "WELCOME_DESAC") {
      const serverID = interaction.guild.id;
      const serverConfig = await ServerConfig.findOne({ serverID: serverID });
    
      if (!serverConfig) {
        console.error('ServerConfig not found for server ID:', serverID);
        return;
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
    if (interaction.customId === "IMPLICATION_DESAC") {
      const serverID = interaction.guild.id;
      const serverConfig = await ServerConfig.findOne({ serverID: serverID });
    
      if (!serverConfig) {
        console.error('ServerConfig not found for server ID:', serverID);
        return;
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
    if (interaction.customId === "SUGG_DESAC") return reinitialiserSalonSuggestions(interaction);
    if (interaction.customId === "DAILY_DESAC") return reinitialiserDaily(interaction);
    if (interaction.customId === "ROLES_DESAC") {

    }
    if (interaction.customId === "TICKET_DESAC") return reinitialiserTickets(interaction);
    if (interaction.customId === "BINGO_DESAC") return reinitialiserBingo(interaction);

    if (interaction.customId === "SEARCHMATE_APEX_BUTTON") return rechercherApex(interaction);
    if (interaction.customId === "SEARCHMATE_COD_BUTTON") return rechercherCod(interaction);
    if (interaction.isButton() && interaction.customId.startsWith(CANCEL_PREFIX)) {
      await handleCancelSearch(interaction);
    }

    //Bouton pour crée un vocal pour Apex Legends
    if (interaction.customId === "OPENVOC_APEX_BUTTON") return ouvrirVocalApex(interaction);
    //Bouton pour crée un vocal pour Call of Duty
    if (interaction.customId === "OPENVOC_COD_BUTTON") return ouvrirVocalCod(interaction);

    // Statistiques Apex Legends (bouton et modale d'enregistrement) : voir interactions/apexStats.js
    if (await gererApexStats(interaction)) return;

    // Bouton statistique Call of Duty
    if (interaction.customId === 'STATS_COD_BUTTON') {
      await interaction.reply({ content: "Ceci n'est malheuresement pas encore disponible.", flags: MessageFlags.Ephemeral });
    }

    if (interaction.channel === null) return;
    if (!interaction.isCommand()) return;
    if (!bot.commands.has(interaction.commandName)) return;

    const TIMEOUT_MS = 5000;
    const timeout = setTimeout(async () => {
      if (interaction.deferred || interaction.replied) return;

      try {
        await interaction.reply({
          content: "**L'exécution de la commande prend plus de temps que prévu. Merci de patienter...**",
          flags: MessageFlags.Ephemeral,
        });
      } catch (_) {}
    }, TIMEOUT_MS);

    try {
      await bot.commands.get(interaction.commandName).execute(interaction, bot);
    } catch (error) {
      await signalerErreur(interaction, error, {
        contexte: `Commande /${interaction.commandName}`,
        message: "**Une erreur est survenue lors de l'exécution de la commande -> contacte `tbmpqf`.**",
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
