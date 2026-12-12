// Tickets : panneau à menu déroulant publié depuis /setconfig, ouverture (un ticket ouvert par membre),
// prise en charge par le staff, blocage, transcript dans les logs à la fermeture, délai entre messages,
// fermeture des tickets vides (sans message de l'auteur) et des tickets inactifs.
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField,
  StringSelectMenuBuilder,
} = require("discord.js");
const { journaliserErreur } = require("./erreurs");
const ServerConfig = require("../models/serverConfig");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");
const { journalActif } = require("./journal");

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
// Bouton « Je m'en occupe » une fois pris : son identifiant porte celui du staff, son libellé son nom.
const PREFIXE_PRISE = "TICKET_CLAIMED_";
const LIBELLE_DEBLOQUER = "Débloquer le ticket";
// Transcript : au plus 1000 messages (les plus récents sont gardés), dates au fuseau de Paris.
const MESSAGES_MAX_TRANSCRIPT = 1000;
const FORMAT_TRANSCRIPT = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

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

// Boutons du ticket. Le bouton « Je m'en occupe » devient « Pris en charge par … » (désactivé) une fois pris.
function ligneActionsTicket(bloque, prise = null) {
  const boutonPrise = prise
    ? new ButtonBuilder()
        .setCustomId(`${PREFIXE_PRISE}${prise.id}`)
        .setEmoji("🙋")
        .setLabel(`Pris en charge par ${prise.nom}`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(true)
    : new ButtonBuilder()
        .setCustomId("TICKET_CLAIM")
        .setEmoji("🙋")
        .setLabel("Je m'en occupe")
        .setStyle(ButtonStyle.Primary);

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("DELETE_TICKET")
      .setEmoji("❌")
      .setLabel("Supprimer le ticket")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("TICKET_LOCK")
      .setEmoji(bloque ? "🔓" : "🔒")
      .setLabel(bloque ? LIBELLE_DEBLOQUER : "Bloquer le ticket")
      .setStyle(bloque ? ButtonStyle.Success : ButtonStyle.Secondary),
    boutonPrise
  );
}

// Boutons d'un message, qu'il vienne de discord.js (customId) ou de l'API (custom_id).
function boutonsDuMessage(message) {
  return (message?.components ?? []).flatMap((ligne) => ligne.components ?? []);
}

function identifiantBouton(bouton) {
  return bouton.customId ?? bouton.custom_id ?? "";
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
    if (precedent) await precedent.delete().catch(journaliserErreur("tickets : suppression de l'ancien panneau"));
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

  const existingChannel = trouverTicketOuvert(interaction.guild, parentChannel.parentId, interaction.user);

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
    topic: ticketTopic(interaction.user.id),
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

// Un membre n'a qu'un ticket ouvert à la fois. Le ticket porte l'identifiant de son auteur dans son sujet :
// un ticket ouvert avant cette règle (sans sujet) est reconnu à son nom exact, jamais à une partie du nom.
function ticketTopic(idMembre) {
  return `Ticket ouvert par <@${idMembre}>`;
}

// Les salons de ticket ouverts par ce membre, quelle que soit leur catégorie : le sujet du salon désigne son auteur.
function ticketsOuvertsDe(guild, idMembre) {
  const sujet = ticketTopic(idMembre);
  return [...guild.channels.cache.values()].filter((salon) => salon.topic === sujet);
}

function idTicketDuSalon(salon) {
  return salon.topic?.match(/<@!?(\d+)>/)?.[1] ?? null;
}

function trouverTicketOuvert(guild, idCategorie, membre) {
  return (
    guild.channels.cache.find((salon) => {
      if (!salon.name?.includes(MARQUEUR_TICKET) || salon.parentId !== idCategorie) return false;
      const proprietaire = idTicketDuSalon(salon);
      if (proprietaire) return proprietaire === membre.id;
      return salon.name.endsWith(`${MARQUEUR_TICKET}${membre.username}`);
    }) ?? null
  );
}

// Le staff : permission de gérer les salons, ou rôle administrateur des tickets.
function estStaffTicket(interaction, serverConfig) {
  return Boolean(
    interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageChannels) ||
      (serverConfig?.ticketAdminRoleID && interaction.member?.roles?.cache?.has(serverConfig.ticketAdminRoleID))
  );
}

// Qui a pris le ticket en charge : { id, nom } lu sur le bouton, ou null.
function priseDuMessage(message) {
  const bouton = boutonsDuMessage(message).find((b) => identifiantBouton(b).startsWith(PREFIXE_PRISE));
  if (!bouton) return null;
  return {
    id: identifiantBouton(bouton).slice(PREFIXE_PRISE.length),
    nom: (bouton.label ?? "").replace(/^Pris en charge par /, ""),
  };
}

// Le ticket est-il bloqué ? Lu sur le bouton de blocage du message.
function estBloque(message) {
  return boutonsDuMessage(message).some((b) => identifiantBouton(b) === "TICKET_LOCK" && b.label === LIBELLE_DEBLOQUER);
}

// Texte du transcript : une ligne par message, du plus ancien au plus récent.
function formaterTranscript({ titre, messages }) {
  const lignes = [titre, ""];
  for (const message of messages) {
    const date = FORMAT_TRANSCRIPT.format(new Date(message.createdTimestamp));
    const auteur = message.author?.username ?? "inconnu";
    const pieces = Array.from(message.attachments?.values?.() ?? []).map((piece) => `[pièce jointe : ${piece.url}]`);
    const embeds = (message.embeds ?? []).map((embed) => `[embed : ${embed.title ?? embed.description ?? ""}]`);
    const corps = [message.content ?? "", ...pieces, ...embeds].filter(Boolean).join(" ");
    lignes.push(`[${date}] ${auteur} : ${corps || "(message vide)"}`);
  }
  return lignes.join("\n");
}

// Messages du salon, du plus ancien au plus récent, lus par lots de 100.
async function recupererMessages(salon) {
  const recents = [];
  let avant = null;
  while (recents.length < MESSAGES_MAX_TRANSCRIPT) {
    const options = avant ? { limit: 100, before: avant } : { limit: 100 };
    const lot = Array.from((await salon.messages.fetch(options)).values());
    if (lot.length === 0) break;
    recents.push(...lot); // chaque lot va du plus récent au plus ancien
    avant = lot[lot.length - 1].id;
    if (lot.length < 100) break;
  }
  return recents.slice(0, MESSAGES_MAX_TRANSCRIPT).reverse();
}

// Envoie le transcript dans le salon des logs. Sans salon des logs réglé, rien n'est envoyé.
async function archiverTicket(salon, { par, raison }) {
  const config = await ServerConfig.findOne({ serverID: salon.guild.id });
  const journal = config?.logChannelID ? salon.guild.channels.cache.get(config.logChannelID) : null;
  if (!journal || !journalActif(config, "tickets")) return false;

  const messages = await recupererMessages(salon);
  const limite = messages.length >= MESSAGES_MAX_TRANSCRIPT ? ` (limité aux ${MESSAGES_MAX_TRANSCRIPT} derniers)` : "";
  const titre = [
    `Transcript du ticket « ${salon.name} »`,
    `Auteur : ${idTicketDuSalon(salon) ?? "inconnu"}`,
    `Fermé ${par ? `par ${par.username}` : "automatiquement"} : ${raison}`,
    `${messages.length} message(s)${limite}`,
  ].join("\n");
  const radical = salon.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "ticket";
  const nomFichier = `transcript-${radical}-${new Date().toISOString().slice(0, 10)}.txt`;
  await journal.send({
    content: `🧾丨Transcript d'un ticket fermé : ${raison}`,
    files: [new AttachmentBuilder(Buffer.from(formaterTranscript({ titre, messages }), "utf8"), { name: nomFichier })],
  });
  return true;
}

// Ferme un ticket : le transcript part d'abord dans les logs. Un échec d'envoi ne bloque pas la suppression du salon.
async function fermerTicket(salon, { par = null, raison }) {
  await archiverTicket(salon, { par, raison }).catch((erreur) =>
    console.error(`[TICKETS] Transcript impossible sur le salon ${salon.id} :`, erreur)
  );
  await salon.delete(raison);
}

// Bouton « Je m'en occupe » : le staff prend le ticket en charge. Le bouton affiche son nom et se désactive.
async function prendreEnCharge(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!estStaffTicket(interaction, serverConfig)) {
    return interaction.reply({ content: "Seul le staff peut prendre un ticket en charge.", flags: MessageFlags.Ephemeral });
  }
  if (priseDuMessage(interaction.message)) {
    return interaction.reply({ content: "Ce ticket est déjà pris en charge.", flags: MessageFlags.Ephemeral });
  }

  const nom = interaction.member?.displayName ?? interaction.user.username;
  await interaction.update({
    components: [ligneActionsTicket(estBloque(interaction.message), { id: interaction.user.id, nom })],
  });
  await interaction.channel.send(`🙋丨<@${interaction.user.id}> s'occupe de ce ticket.`);
}

// Bouton « Bloquer le ticket » : l'auteur du ticket ne peut plus écrire. Le staff, lui, répond toujours.
async function basculerBlocage(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });

  if (!estStaffTicket(interaction, serverConfig)) {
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
  await interaction.update({ components: [ligneActionsTicket(!dejaBloque, priseDuMessage(interaction.message))] });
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
    await fermerTicket(salon, { raison: "Ticket inactif : fermé automatiquement" });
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
    await fermerTicket(salon, { raison: "Ticket vide : aucun message de l'auteur, fermé automatiquement" });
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
  prendreEnCharge,
  fermerTicket,
  trouverTicketOuvert,
  ticketTopic,
  ticketsOuvertsDe,
  priseDuMessage,
  estBloque,
  formaterTranscript,
  decisionInactivite,
  decisionTicketVide,
  controlerTicketVide,
  controlerTicketsInactifs,
  controlerTicketsVides,
};
