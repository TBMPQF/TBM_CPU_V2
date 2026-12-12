const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { SERVEUR_TBM_ID } = require("../utils/serveurs");

// Règlement du serveur : panneau de validation publié depuis /setconfig, et validation par les membres.
// validerReglement renvoie true quand l'ancien bloc s'arrêtait là (return) : voir Events/interactionCreate.js.

// Publie le panneau du règlement dans le salon configuré (bouton « Publier » de /setconfig).
async function publierPanneauReglement(interaction, bot) {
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
  const delaiConformite = interaction.guild.id === SERVEUR_TBM_ID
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

// Bouton « Valider le règlement » : donne au membre le rôle du règlement.
async function validerReglement(interaction) {
  const serverConfig = await ServerConfig.findOne({ serverID: interaction.guild.id });
  if (!serverConfig?.roleReglementID) {
    await interaction.reply({
      content: "Aucun **rôle règlement** n’est configuré. Configure-le d’abord dans `Modifier Salons/Rôles`.",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const member = interaction.member;
  const role = interaction.guild.roles.cache.get(serverConfig.roleReglementID);
  if (!role) {
    await interaction.reply({ content: "Le rôle configuré n’existe plus.", flags: MessageFlags.Ephemeral });
    return true;
  }

  if (member.roles.cache.has(role.id)) {
    await interaction.reply({ content: "Tu as déjà validé le règlement. Quelque chose à te reprocher ?", flags: MessageFlags.Ephemeral });
    return true;
  }

  try {
    await member.roles.add(role);
  } catch (erreur) {
    console.error("[REGLEMENT] Attribution du rôle impossible :", erreur.message);
    await interaction.reply({ content: "😵丨Je n'ai pas pu t'attribuer le rôle. Préviens un modérateur.", flags: MessageFlags.Ephemeral });
    return true;
  }
  await interaction.reply({ content: "✅ Règlement validé. Bienvenue !", flags: MessageFlags.Ephemeral });
}

module.exports = { publierPanneauReglement, validerReglement };
