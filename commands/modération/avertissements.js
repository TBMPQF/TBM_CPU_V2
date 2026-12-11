const { EmbedBuilder, MessageFlags, PermissionFlagsBits } = require("discord.js");
const { lireCasier } = require("../../utils/casier");
const { resumeCasier } = require("../../utils/sanctions");
const { enGras } = require("../../utils/typographie");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "avertissements",
  description: "丨𝐂onsulte le casier d'un membre : avertissements, mute et sanctions.",
  dm: false,
  permission: Number(PermissionFlagsBits.ModerateMembers),
  options: [
    { type: 6, name: "membre", description: "Le membre dont tu veux voir le casier.", required: true },
  ],

  async execute(interaction) {
    try {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
        return await interaction.reply({
          content: "🔒丨Tu n'as pas le droit de consulter les casiers.",
          flags: MessageFlags.Ephemeral,
        });
      }
      const utilisateur = interaction.options.getUser("membre", true);
      const casier = await lireCasier({ userId: utilisateur.id, guildId: interaction.guild.id });
      const resume = resumeCasier(casier);
      const embed = new EmbedBuilder()
        .setColor("#b3c7ff")
        .setTitle(`丨${enGras(`Casier de ${utilisateur.tag}`)}`)
        .setThumbnail(utilisateur.displayAvatarURL({ dynamic: true, size: 256 }))
        .addFields(
          { name: "Avertissements", value: String(resume.avertissements), inline: true },
          { name: "Mute", value: resume.mute, inline: true },
          { name: "Dernières sanctions", value: resume.historique },
        );
      return await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/avertissements" });
    }
  },
};
