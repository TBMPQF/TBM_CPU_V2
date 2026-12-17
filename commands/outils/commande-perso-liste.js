const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require("discord.js");
const { listerCommandes, resumeCommande } = require("../../utils/commandesPersonnalisees");

const LIMITE_DESCRIPTION = 4096;

module.exports = {
  name: "commande-perso-liste",
  description: "Affiche les réponses automatiques configurées sur ce serveur.",
  longDescription: `📋 Liste les commandes personnalisées du serveur, avec leur type et le début de leur réponse.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const commandes = await listerCommandes(interaction.guild.id);
    if (commandes.length === 0) {
      return interaction.editReply({ content: "Aucune commande personnalisée sur ce serveur. Utilise `/commande-perso-ajouter` pour en créer une." });
    }

    const description = commandes.map(resumeCommande).join("\n").slice(0, LIMITE_DESCRIPTION);
    const embed = new EmbedBuilder()
      .setTitle(`Commandes personnalisées (${commandes.length})`)
      .setDescription(description);
    return interaction.editReply({ embeds: [embed] });
  },
};
