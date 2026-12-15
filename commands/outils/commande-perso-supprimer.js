const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { supprimerCommande } = require("../../utils/commandesPersonnalisees");

module.exports = {
  name: "commande-perso-supprimer",
  description: "Supprime une réponse automatique à partir de son déclencheur.",
  longDescription: `🗑️ Supprime la commande personnalisée dont le déclencheur est indiqué. La casse et les espaces sont ignorés.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [
    {
      type: 3,
      name: "declencheur",
      description: "Le déclencheur de la commande à supprimer",
      required: true,
    },
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const supprimee = await supprimerCommande(interaction.guild.id, interaction.options.getString("declencheur"));
    return interaction.editReply({
      content: supprimee ? "✅丨Commande personnalisée supprimée." : "❌丨Aucune commande personnalisée n'a ce déclencheur.",
    });
  },
};
