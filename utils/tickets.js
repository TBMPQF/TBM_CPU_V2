// Tickets : ouverture par menu déroulant, blocage par le staff, délai entre messages,
// et fermeture automatique des tickets restés sans activité.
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
const { enGras } = require("./typographie");

const MARQUEUR_TICKET = "𝐓icket丨";
const ID_DISBOARD = "302050872383242240";
const DELAI_MESSAGE_TICKET_SECONDES = 5; // délai minimum entre deux messages d'un membre (slowmode)
const DELAI_AVERTISSEMENT_MS = 48 * 60 * 60 * 1000; // inactivité avant avertissement
const DELAI_FERMETURE_MS = 24 * 60 * 60 * 1000; // délai après l'avertissement avant fermeture
const MARQUEUR_AVERTISSEMENT = "inactif";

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

// Décision pure : à partir du dernier message du ticket, faut-il avertir, fermer ou attendre ?
function decisionInactivite({ auteurId, contenu, dateDernierMessage }, maintenant, botId) {
  const ecoule = maintenant - dateDernierMessage;
  const estAvertissement = auteurId === botId && (contenu ?? "").includes(MARQUEUR_AVERTISSEMENT);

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
      `⏳丨${enGras("Ce ticket est inactif depuis 48 heures. Il sera fermé dans 24 heures s'il n'y a pas de nouveau message.")}`
    );
  } else if (action === "fermer") {
    await salon.delete("Ticket inactif : fermé automatiquement");
  }
  return action;
}

// Parcourt les tickets de chaque serveur, un par un, avec une pause entre chaque appel.
async function controlerTicketsInactifs(bot, maintenant = Date.now()) {
  for (const guild of bot.guilds.cache.values()) {
    const salons = guild.channels.cache.filter(
      (salon) => salon.name?.includes(MARQUEUR_TICKET) && typeof salon.send === "function"
    );

    for (const salon of salons.values()) {
      await pause(DELAI_ENTRE_APPELS_MS);
      try {
        await controlerTicketInactif(salon, bot.user.id, maintenant);
      } catch (erreur) {
        console.error(`[TICKETS] Contrôle impossible sur le salon ${salon.id} :`, erreur);
      }
    }
  }
}

module.exports = {
  CATEGORIES,
  MARQUEUR_TICKET,
  DELAI_AVERTISSEMENT_MS,
  DELAI_FERMETURE_MS,
  menuCategoriesTicket,
  ligneActionsTicket,
  ouvrirTicket,
  basculerBlocage,
  decisionInactivite,
  controlerTicketsInactifs,
};
