const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { listerEquipes, MAX_PAR_SERVEUR } = require("../../utils/equipesTwitch");

module.exports = {
  name: "equipe-twitch-liste",
  description: "Affiche les équipes Twitch suivies sur ce serveur.",
  longDescription: `🟣 **Liste des équipes Twitch suivies sur ce serveur**, avec le nombre de membres et le salon des annonces. Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const equipes = await listerEquipes(interaction.guild.id);
    if (equipes.length === 0) {
      return interaction.editReply({ content: "Aucune équipe Twitch suivie sur ce serveur. Ajoute-en une avec /equipe-twitch-ajouter." });
    }
    const lignes = equipes.map((equipe) => `• **${equipe.nomAffiche || equipe.equipe}** (\`${equipe.equipe}\`) : ${(equipe.membres ?? []).length} membre(s), annonces dans <#${equipe.salonID}>`);
    return interaction.editReply({
      content: `🟣 Équipes Twitch suivies (${equipes.length}/${MAX_PAR_SERVEUR}) :\n${lignes.join("\n")}`,
    });
  },
};
