const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { retirerEquipe } = require("../../utils/equipesTwitch");

module.exports = {
  name: "equipe-twitch-retirer",
  description: "Arrête les alertes d'une équipe Twitch sur ce serveur.",
  longDescription: `🟣 **Retire une équipe Twitch suivie sur ce serveur.** Ses membres ne seront plus annoncés. Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [
    {
      type: 3,
      name: "equipe",
      description: "Nom de l'équipe Twitch, ou son lien twitch.tv/team/…",
      required: true,
    },
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const retiree = await retirerEquipe({
      serverID: interaction.guild.id,
      saisie: interaction.options.getString("equipe"),
    });
    return interaction.editReply({
      content: retiree
        ? "✅丨Équipe retirée : elle n'est plus suivie sur ce serveur."
        : "❌丨Cette équipe n'est pas suivie sur ce serveur (vérifie le nom avec /equipe-twitch-liste).",
    });
  },
};
