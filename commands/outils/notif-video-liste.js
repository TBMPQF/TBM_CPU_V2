const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require("discord.js");
const { listerAbonnements, kickDisponible } = require("../../utils/notificationsVideo");

module.exports = {
  name: "notif-video-liste",
  description: "Affiche les chaînes YouTube et Kick suivies sur ce serveur, et l'état de Kick.",
  longDescription: `📋 Liste les abonnements aux vidéos YouTube et aux directs Kick, avec le salon d'annonce. Indique si Kick est disponible.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const abonnements = await listerAbonnements(interaction.guild.id);
    const lignes = abonnements.map((abonnement) => {
      const libelle = abonnement.plateforme === "youtube" ? "📺 YouTube" : "🟢 Kick";
      return `• ${libelle} · \`${abonnement.identifiant}\` → <#${abonnement.salonID}>`;
    });
    const etatKick = kickDisponible()
      ? "Kick : disponible."
      : "Kick : désactivé (aucun jeton d'accès Kick n'est configuré pour le bot).";

    const embed = new EmbedBuilder()
      .setTitle("Notifications vidéo et direct")
      .setDescription(lignes.length > 0 ? lignes.join("\n") : "Aucun abonnement sur ce serveur.")
      .setFooter({ text: etatKick });
    return interaction.editReply({ embeds: [embed] });
  },
};
