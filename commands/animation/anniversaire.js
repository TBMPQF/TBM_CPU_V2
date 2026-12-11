const { MessageFlags } = require("discord.js");
const Anniversaire = require("../../models/anniversaire");
const { ouvrirFormulaireAnniversaire } = require("../../interactions/anniversaire");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "anniversaire",
  description: "丨𝐄nregistre ton anniversaire (jour et mois) pour qu'il soit fêté sur le serveur.",
  dm: false,
  // Ouvert à tous : chacun ne gère que son propre anniversaire.
  permission: "Aucune",
  options: [
    { type: 5, name: "supprimer", description: "Supprime ton anniversaire de ce serveur.", required: false },
  ],

  async execute(interaction) {
    try {
      if (interaction.options.getBoolean("supprimer")) {
        await Anniversaire.deleteOne({ guildId: interaction.guildId, userId: interaction.user.id });
        return await interaction.reply({ content: "🗑️丨Ton anniversaire a été supprimé.", flags: MessageFlags.Ephemeral });
      }
      return await ouvrirFormulaireAnniversaire(interaction);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/anniversaire" });
    }
  },
};
