const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { supprimerAbonnement } = require("../../utils/notificationsVideo");

module.exports = {
  name: "notif-video-retirer",
  description: "Retire une notification de vidéos YouTube ou de directs Kick.",
  longDescription: `🗑️ Retire l'abonnement d'une chaîne YouTube ou Kick. Les annonces de cette chaîne s'arrêtent.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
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
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const retiree = await supprimerAbonnement({
      serverID: interaction.guild.id,
      plateforme: (interaction.options.getString("plateforme") ?? "").trim().toLowerCase(),
      saisie: interaction.options.getString("identifiant"),
    });
    return interaction.editReply({
      content: retiree
        ? "✅丨Abonnement retiré."
        : "❌丨Aucun abonnement ne correspond à cette plateforme et à cet identifiant.",
    });
  },
};
