const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ouvrirFormulaireConcours } = require("../../interactions/concours");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "concours",
  description: "丨𝐋ance un concours : les membres participent avec un bouton, le tirage se fait à la fin.",
  dm: false,
  // Visible pour qui peut gérer les messages ; la modale revérifie ce droit à l'envoi.
  permission: Number(PermissionFlagsBits.ManageMessages),

  async execute(interaction) {
    try {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        return await interaction.reply({
          content: "🔒丨Tu n'as pas le droit de lancer un concours.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return await ouvrirFormulaireConcours(interaction);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/concours" });
    }
  },
};
