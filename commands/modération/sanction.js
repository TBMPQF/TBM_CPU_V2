const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ouvrirMenuSanction } = require("../../interactions/sanctions");
const { DROITS_SANCTIONS } = require("../../utils/sanctions");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "sanction",
  description: "丨𝐒anctionne un membre : avertissement, timeout, expulsion ou bannissement.",
  dm: false,
  // Visible pour qui peut modérer, expulser ou bannir ; chaque sanction revérifie son droit.
  permission: Number(PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers),
  options: [
    { type: 6, name: "membre", description: "Le membre à sanctionner.", required: true },
  ],

  async execute(interaction) {
    try {
      if (!interaction.memberPermissions?.any(DROITS_SANCTIONS)) {
        return await interaction.reply({
          content: "🔒丨Tu n'as pas le droit de sanctionner un membre.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return await ouvrirMenuSanction(interaction, interaction.options.getUser("membre", true));
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/sanction" });
    }
  },
};
