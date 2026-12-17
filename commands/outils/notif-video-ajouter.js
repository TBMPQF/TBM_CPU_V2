const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ajouterAbonnement } = require("../../utils/notificationsVideo");

module.exports = {
  name: "notif-video-ajouter",
  description: "Annonce les nouvelles vidéos YouTube ou les directs Kick d'une chaîne dans un salon.",
  longDescription: `📺 **Notifications de vidéos et de directs.**\n\n• **YouTube** : identifiant de la chaîne (commence par UC) ou son lien youtube.com/channel/UC… Une annonce par nouvelle vidéo.\n• **Kick** : nom de la chaîne ou son lien kick.com/… Une annonce au début de chaque direct. Kick n'est disponible que si le bot a un jeton d'accès Kick configuré.\n\nLe premier passage est silencieux : ce qui est déjà publié ou déjà en direct n'est pas annoncé. Aucune mention n'est notifiée. Maximum 10 abonnements par serveur.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [
    {
      type: 3,
      name: "plateforme",
      description: "youtube ou kick",
      required: true,
    },
    {
      type: 3,
      name: "identifiant",
      description: "Identifiant YouTube (UC…) ou nom Kick, ou leur lien",
      required: true,
    },
    {
      type: 7,
      name: "salon",
      description: "Salon où publier les annonces (par défaut : ce salon)",
      required: false,
    },
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const salon = interaction.options.getChannel("salon") ?? interaction.channel;
    if (!salon?.isTextBased?.()) {
      return interaction.editReply({ content: "❌丨Les annonces ne peuvent être publiées que dans un salon textuel." });
    }

    const resultat = await ajouterAbonnement({
      serverID: interaction.guild.id,
      plateforme: (interaction.options.getString("plateforme") ?? "").trim().toLowerCase(),
      saisie: interaction.options.getString("identifiant"),
      salonID: salon.id,
    });

    if (!resultat.ok) {
      return interaction.editReply({ content: `❌丨Abonnement refusé : ${resultat.erreur}` });
    }
    return interaction.editReply({
      content: resultat.remplacee
        ? `✅丨Abonnement mis à jour : les annonces partent dans <#${salon.id}>.`
        : `✅丨Abonnement ajouté : les nouvelles publications seront annoncées dans <#${salon.id}>. Ce qui est déjà publié ou en direct ne sera pas annoncé.`,
    });
  },
};
