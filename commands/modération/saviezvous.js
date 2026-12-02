const { MessageFlags } = require("discord.js");
const ServerConfig = require("../../models/serverConfig");

module.exports = {
  name: "saviezvous",
  description: "Publie un fait « le saviez-vous » chaque jour dans ce salon.",
  longDescription:
    "Lance la commande dans le salon voulu : un fait aléatoire y sera publié une fois par jour. Mets `desactiver` sur vrai pour arrêter.",
  dm: false,
  permission: 8,
  options: [
    {
      type: 5,
      name: "desactiver",
      description: "Mettre sur vrai pour arrêter les faits sur ce serveur.",
      required: false,
    },
  ],

  async execute(interaction) {
    const desactiver = interaction.options.getBoolean("desactiver") ?? false;
    const conf = await ServerConfig.findOne({ serverID: interaction.guild.id });

    if (!conf) {
      return interaction.reply({
        content: "Ce serveur n'est pas encore enregistré dans la base. Relance le bot puis réessaie.",
        flags: MessageFlags.Ephemeral,
      });
    }

    conf.saviezVousChannelID = desactiver ? null : interaction.channel.id;
    await conf.save();

    return interaction.reply({
      content: desactiver
        ? "💡丨Les faits « le saviez-vous » sont désactivés sur ce serveur."
        : `💡丨Un fait « le saviez-vous » sera publié chaque jour dans ${interaction.channel}.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
