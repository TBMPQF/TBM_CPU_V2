const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { collecterSante, construireEmbedSante } = require("../../utils/diagnostic");

module.exports = {
  name: "sante",
  description: "Affiche l'état du bot : Discord, base de données, salons, fil boutique, Minecraft et dernière erreur.",
  longDescription: ` 🩺 **Vérifier que le bot fonctionne** sans fouiller dans les logs.\n\n🔎 Le rapport lit l'état réel : latence Discord, connexion et ping de la base, permissions du salon des logs, fil « boutique », suivi Minecraft et dernière erreur enregistrée.\n\n🔒 Réservé aux administrateurs. Lecture seule : aucune donnée n'est modifiée.`,
  dm: false,
  permission: Number(PermissionFlagsBits.Administrator),
  options: [],

  async execute(interaction, bot) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux administrateurs.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const donnees = await collecterSante({ bot, guild: interaction.guild });
    await interaction.editReply({ embeds: [construireEmbedSante(donnees)] });
  },
};
