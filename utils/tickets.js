// Tickets : panneau à menu déroulant publié depuis /setconfig, ouverture, blocage par le staff,
// délai entre messages, fermeture des tickets vides (sans message de l'auteur) et des tickets inactifs.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField,
  StringSelectMenuBuilder,
} = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");

const MARQUEUR_TICKET = "𝐓icket丨";
const ID_DISBOARD = "302050872383242240";
const DELAI_MESSAGE_TICKET_SECONDES = 5; // délai minimum entre deux messages d'un membre (slowmode)
const DELAI_AVERTISSEMENT_MS = 48 * 60 * 60 * 1000; // inactivité avant avertissement
const DELAI_FERMETURE_MS = 24 * 60 * 60 * 1000; // délai après l'avertissement avant fermeture
const DELAI_TICKET_VIDE_AVERTISSEMENT_MS = 10 * 60 * 1000; // ticket sans message de l'auteur : avertissement après 10 min
const DELAI_TICKET_VIDE_FERMETURE_MS = 5 * 60 * 1000; // puis fermeture 5 min après l'avertissement
// Les avertissements sont écrits en clair (sans gras) : le bot les reconnaît à ces mots.
const MARQUEUR_AVERTISSEMENT_INACTIF = "Ce ticket est inactif";
const MARQUEUR_AVERTISSEMENT_VIDE = "Ce ticket est vide";

const CATEGORIES = [
  { value: "question", label: "Question", emoji: "❓", description: "Une question sur le serveur ou sur le bot" },
  { value: "signalement", label: "Signalement", emoji: "🚨", description: "Signaler un comportement ou un problème" },
  { value: "support", label: "Support", emoji: "🛠️", description: "Une aide technique ou une demande particulière" },
  { value: "autre", label: "Autre", emoji: "💬", description: "Tout ce qui ne rentre pas dans les autres catégories" },
];

function menuCategoriesTicket() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("TICKET_SELECT")
      .setPlaceholder("丨𝐂hoisis la raison de ton ticket")
      .addOptions(
        CATEGORIES.map((categorie) => ({
          label: categorie.label,
          value: categorie.value,
          emoji: categorie.emoji,
          description: categorie.description,
        }))
      )
  );
}

function ligneActionsTicket(bloque) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("DELETE_TICKET")
      .setEmoji("❌")
      .setLabel("Supprimer le ticket")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("TICKET_LOCK")
      .setEmoji(bloque ? "🔓" : "🔒")
      .setLabel(bloque ? "Débloquer le ticket" : "Bloquer le ticket")
      .setStyle(bloque ? ButtonStyle.Success : ButtonStyle.Secondary)
  );
}

// Message du panneau : règles et menu déroulant pour ouvrir un ticket.
function construirePanneauTicket(guild) {
  const icone = guild.iconURL() ?? undefined;
  const embed = new EmbedBuilder()
    .setColor("#b3c7ff")
    .setTitle(`―――――― :inbox_tray: 𝐎uvrir un 𝐓icket :inbox_tray: ――――――`)
    .setDescription(
      `\n**𝐌erci de respecter les règles concernant les \`𝐓ickets\` !**\n\n\`1.\` 𝐍e pas créer de ticket sans raison.\n\n\`2.\` 𝐍e pas mentionner le staff sauf si vous n'avez pas eu de réponse durant 24h.\n\n\`3.\` 𝐍e pas créer de ticket pour insulter le staff ou une autre personne.\n\n\`4.\` 𝐔n ticket sans message de ta part est fermé automatiquement au bout de 15 minutes.`
    )
    .setFooter({ text: `𝐂ordialement, l'équipe ${guild.name}`, iconURL: icone });
  if (icone) embed.setThumbnail(icone);
  return embed;
}

// Bouton « Envoyer » de /setconfig → TICKET : publie le panneau dans le salon des tickets.
// Le panneau précédent est supprimé pour ne pas en avoir deux.
async function envoyerPanneauTicket(interaction, bot) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!serverConfig?.ticketChannelID) {
    return interaction.reply({
      content: "Aucun salon pour les 𝐓ickets n'est configuré pour ce serveur. Veuillez en __configurer__ un en séléctionnant `Modifié Salon`.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const salon = await bot.channels.fetch(serverConfig.ticketChannelID).catch(() => null);
  if (!salon) {
    return interaction.editReply({ content: "😵丨Le salon des tickets est introuvable. Reconfigure-le dans `/setconfig`." });
  }

  if (serverConfig.ticketPanelMessageID) {
    const precedent = await salon.messages.fetch(serverConfig.ticketPanelMessageID).catch(() => null);
    if (precedent) await precedent.delete().catch(() => {});
  }

  const panneau = await salon.send({
    embeds: [construirePanneauTicket(interaction.guild)],
    components: [menuCategoriesTicket()],
  });
  await ServerConfig.updateOne({ serverID: interaction.guild.id }, { ticketPanelMessageID: panneau.id });

  return interaction.editReply({ content: `🤘丨Le panneau des tickets est envoyé dans ${salon}.` });
}

// Ouvre un ticket. valeurCategorie : choix du menu déroulant, ou null pour les anciens boutons.
async function ouvrirTicket(interaction, valeurCategorie) {
  const categorie = CATEGORIES.find((c) => c.value === valeurCategorie) ?? null;
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const AdminRoleID = serverConfig?.ticketAdminRoleID;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const parentChannel = interaction.channel;

  const existingChannel = interaction.guild.channels.cache.find(
    (channel) =>
      channel.name.includes(`${MARQUEUR_TICKET}${interaction.user.username}`) &&
      channel.parentId === parentChannel.parentId
  );

  if (existingChannel) {
    await interaction.editReply({
      content:
        "丨𝐖hoa, du calme champion ! 𝐓u as déjà un __ticket__ ouvert. 𝐎n n'est pas des robots... enfin presque. 𝐋aisse-nous un peu de temps avant d'en ouvrir un autre !",
    });
    return;
  }

  const permissionOverwrites = [
    {
      id: interaction.guild.roles.everyone.id,
      deny: [PermissionsBitField.Flags.ViewChannel],
    },
    {
      id: interaction.user.id,
      allow: [PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ViewChannel],
    },
    {
      id: ID_DISBOARD,
      deny: [PermissionsBitField.Flags.ViewChannel],
    },
  ];

  if (AdminRoleID) {
    permissionOverwrites.push({
      id: AdminRoleID,
      allow: [PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ViewChannel],
    });
  }

  const channel = await interaction.guild.channels.create({
    name: `🎫丨${MARQUEUR_TICKET}${interaction.user.username}`,
    parent: parentChannel.parentId,
    type: ChannelType.GuildText,
    permissionOverwrites,
    rateLimitPerUser: DELAI_MESSAGE_TICKET_SECONDES,
  });

  const ligneCategorie = categorie ? `\n**Catégorie :** ${categorie.emoji} ${categorie.label}` : "";
  const clearembed = new EmbedBuilder()
    .setDescription(
      `${interaction.user}${ligneCategorie}\n丨𝐓on dossier va être étudié, __merci d'être patient__, notre équipe s'occupe de tout !`
    )
    .setColor("Blue");

  await channel.send({
    embeds: [clearembed],
    components: [ligneActionsTicket(false)],
  });

  if (!AdminRoleID) {
    await channel.send(
      "⚠丨__**Attention**__丨Le rôle d'administrateur __n'est pas__ défini pour la gestion des tickets. Un modérateur vient d'être contacté pour traiter le problème dans les plus brefs délais, désolé de l'attente."
    );
  }

  await interaction.editReply({
    content: "丨𝐍otre équipe arrive à ton soutien camarade !",
  });
}

// Bouton « Bloquer le ticket » : l'auteur du ticket ne peut plus écrire. Le staff, lui, répond toujours.
async function basculerBlocage(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  const estStaff =
    interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageChannels) ||
    Boolean(serverConfig?.ticketAdminRoleID && interaction.member?.roles?.cache?.has(serverConfig.ticketAdminRoleID));

  if (!estStaff) {
    return interaction.reply({
      content: "Seul le staff peut bloquer ou débloquer un ticket.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // L'auteur est mentionné dans le message d'ouverture du ticket
  const idAuteur = interaction.message.embeds[0]?.description?.match(/<@!?(\d+)>/)?.[1];
  if (!idAuteur) {
    return interaction.reply({
      content: "Impossible de retrouver l'auteur de ce ticket.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const dejaBloque =
    interaction.channel.permissionOverwrites.cache.get(idAuteur)?.deny.has(PermissionsBitField.Flags.SendMessages) ?? false;

  await interaction.channel.permissionOverwrites.edit(idAuteur, { SendMessages: dejaBloque });
  await interaction.update({ components: [ligneActionsTicket(!dejaBloque)] });
  await interaction.channel.send(
    dejaBloque
      ? "🔓丨Le ticket est débloqué, son auteur peut de nouveau écrire."
      : "🔒丨Le ticket est bloqué : son auteur ne peut plus écrire, le staff reste disponible."
  );
}

// Décision pure : ticket inactif depuis 48 h, puis fermé 24 h après l'avertissement.
function decisionInactivite({ auteurId, contenu, dateDernierMessage }, maintenant, botId) {
  const ecoule = maintenant - dateDernierMessage;
  const estAvertissement = auteurId === botId && (contenu ?? "").includes(MARQUEUR_AVERTISSEMENT_INACTIF);

  if (estAvertissement) return ecoule >= DELAI_FERMETURE_MS ? "fermer" : "attendre";
  return ecoule >= DELAI_AVERTISSEMENT_MS ? "avertir" : "attendre";
}

async function controlerTicketInactif(salon, botId, maintenant = Date.now()) {
  const messages = await salon.messages.fetch({ limit: 1 });
  const dernier = messages.first();
  const etat = dernier
    ? { auteurId: dernier.author.id, contenu: dernier.content, dateDernierMessage: dernier.createdTimestamp }
    : { auteurId: null, contenu: "", dateDernierMessage: salon.createdTimestamp };

  const action = decisionInactivite(etat, maintenant, botId);
  if (action === "avertir") {
    await salon.send(
      `⏳丨${MARQUEUR_AVERTISSEMENT_INACTIF} depuis 48 heures. Il sera fermé dans 24 heures s'il n'y a pas de nouveau message.`
    );
  } else if (action === "fermer") {
    await salon.delete("Ticket inactif : fermé automatiquement");
  }
  return action;
}

// Décision pure : ticket sans aucun message de son auteur.
// Avertissement 10 min après l'ouverture, fermeture 5 min après l'avertissement.
function decisionTicketVide({ auteurAEcrit, dateOuverture, dateAvertissement }, maintenant) {
  if (auteurAEcrit) return "rien";
  if (dateAvertissement == null) {
    return maintenant - dateOuverture >= DELAI_TICKET_VIDE_AVERTISSEMENT_MS ? "avertir" : "attendre";
  }
  return maintenant - dateAvertissement >= DELAI_TICKET_VIDE_FERMETURE_MS ? "fermer" : "attendre";
}

async function controlerTicketVide(salon, botId, maintenant = Date.now()) {
  const messages = await salon.messages.fetch({ limit: 100 });
  // Au-delà de 100 messages, l'historique n'est plus complet : on ne tranche pas.
  if (messages.size >= 100) return "rien";

  // Le message d'ouverture, le plus ancien du salon, mentionne l'auteur.
  const ouverture = messages.last();
  const idAuteur =
    ouverture?.author.id === botId
      ? ouverture.embeds[0]?.description?.match(/<@!?(\d+)>/)?.[1]
      : undefined;
  if (!idAuteur) return "rien";

  const auteurAEcrit = messages.some((m) => m.author.id === idAuteur);
  const avertissement = messages.find(
    (m) => m.author.id === botId && m.content.includes(MARQUEUR_AVERTISSEMENT_VIDE)
  );

  const action = decisionTicketVide(
    {
      auteurAEcrit,
      dateOuverture: salon.createdTimestamp,
      dateAvertissement: avertissement?.createdTimestamp ?? null,
    },
    maintenant
  );

  if (action === "avertir") {
    await salon.send(
      `⏳丨${MARQUEUR_AVERTISSEMENT_VIDE} : <@${idAuteur}>, écris ton problème ici dans les 5 minutes, sinon le ticket sera fermé automatiquement.`
    );
  } else if (action === "fermer") {
    await salon.delete("Ticket vide : aucun message de l'auteur, fermé automatiquement");
  }
  return action;
}

// Parcourt les tickets de chaque serveur, un par un, avec une pause entre chaque appel.
function ticketsDuServeur(guild) {
  return guild.channels.cache.filter(
    (salon) => salon.name?.includes(MARQUEUR_TICKET) && typeof salon.send === "function"
  );
}

async function controlerTicketsInactifs(bot, maintenant = Date.now()) {
  for (const guild of bot.guilds.cache.values()) {
    for (const salon of ticketsDuServeur(guild).values()) {
      await pause(DELAI_ENTRE_APPELS_MS);
      try {
        await controlerTicketInactif(salon, bot.user.id, maintenant);
      } catch (erreur) {
        console.error(`[TICKETS] Contrôle impossible sur le salon ${salon.id} :`, erreur);
      }
    }
  }
}

async function controlerTicketsVides(bot, maintenant = Date.now()) {
  for (const guild of bot.guilds.cache.values()) {
    for (const salon of ticketsDuServeur(guild).values()) {
      await pause(DELAI_ENTRE_APPELS_MS);
      try {
        await controlerTicketVide(salon, bot.user.id, maintenant);
      } catch (erreur) {
        console.error(`[TICKETS VIDES] Contrôle impossible sur le salon ${salon.id} :`, erreur);
      }
    }
  }
}

module.exports = {
  CATEGORIES,
  MARQUEUR_TICKET,
  MARQUEUR_AVERTISSEMENT_INACTIF,
  MARQUEUR_AVERTISSEMENT_VIDE,
  DELAI_AVERTISSEMENT_MS,
  DELAI_FERMETURE_MS,
  DELAI_TICKET_VIDE_AVERTISSEMENT_MS,
  DELAI_TICKET_VIDE_FERMETURE_MS,
  menuCategoriesTicket,
  ligneActionsTicket,
  construirePanneauTicket,
  envoyerPanneauTicket,
  ouvrirTicket,
  basculerBlocage,
  decisionInactivite,
  decisionTicketVide,
  controlerTicketVide,
  controlerTicketsInactifs,
  controlerTicketsVides,
};
