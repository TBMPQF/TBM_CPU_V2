const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ouvrirFormulaireSondage } = require("../../interactions/sondage");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "sondage",
  description: "丨𝐋ance un sondage : des réponses en boutons, le résultat est annoncé à la fin.",
  dm: false,
  // Visible pour qui peut gérer les messages ; la modale revérifie ce droit à l'envoi.
  permission: Number(PermissionFlagsBits.ManageMessages),

  async execute(interaction) {
    try {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        return await interaction.reply({
          content: "🔒丨Tu n'as pas le droit de lancer un sondage.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return await ouvrirFormulaireSondage(interaction);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/sondage" });
    }
  },
};
