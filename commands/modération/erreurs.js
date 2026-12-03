const { MessageFlags } = require("discord.js");
const ServerConfig = require("../../models/serverConfig");

module.exports = {
  name: "erreurs",
  description: "Envoie les rapports d'erreurs du bot toutes les 5 heures dans ce salon.",
  longDescription:
    "Lance la commande dans le salon voulu. Un rapport part toutes les 5 heures, et les messages de plus de 13 jours sont supprimés de ce salon. Mets `desactiver` sur vrai pour arrêter.",
  dm: false,
  permission: 8,
  options: [
    {
      type: 5,
      name: "desactiver",
      description: "Mettre sur vrai pour arrêter les rapports sur ce serveur.",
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

    conf.erreursChannelID = desactiver ? null : interaction.channel.id;
    await conf.save();

    return interaction.reply({
      content: desactiver
        ? "🛠️丨Les rapports d'erreurs sont désactivés sur ce serveur."
        : `🛠️丨Les rapports d'erreurs seront envoyés toutes les 5 heures dans ${interaction.channel}.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
