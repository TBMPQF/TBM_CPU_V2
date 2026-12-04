const Discord = require("discord.js");
const { buildBaseSelectMenuRow } = require("../../utils/menuSetconfig");
const { signalerErreur } = require("../../utils/erreursInteraction");

module.exports = {
  name: "setconfig",
  description: "丨𝐂onfiguration du Bot.",
  longDescription: ` 𝐂'est ici que tu peux configurer le bot. 𝐓u peux ainsi modifié les messages, les channels de certaines fonctionnalitées, et bien plus !\n𝐍'oublie pas, chaque réglage est crucial pour faire tourner la machine à café et s'assurer que tout fonctionne sans accroc. ☕️\n𝐃ans ce menu, tu trouveras tout ce dont tu as besoin !\n\n𝐁ref, c'est comme une boîte à outils, mais sans les boulons qui traînent partout. 🔧\n𝐐ue ce soit pour un petit ajustement ou une grande transformation, le pouvoir est entre tes mains ! 💪`,
  dm: false,
  permission: 8,

  async execute(interaction) {
    const guild = interaction.guild;

    const configEMBED = new Discord.EmbedBuilder()
      .setColor("#b3c7ff")
      .setTitle("`丨𝐂onfiguration TBM_CPU V2丨`")
      .setThumbnail(guild.iconURL({ dynamic: true, size: 512 }))
      .setDescription(`𝐁ienvenue dans le centre de **configuration du bot** ! \n𝐈ci, tu as le pouvoir de personnaliser chaque détail : modifie les messages, modifie les rôles, choisis les salons pour chaque fonctionnalité, et bien plus ! ⚙️\n\n 𝐅ais-en un bot à ton image, prêt à briller et à rendre ton serveur unique ! 🚀`);

    try {
      // Réponse éphémère : la configuration n'apparaît que pour l'administrateur qui l'ouvre.
      await interaction.reply({
        embeds: [configEMBED],
        components: [buildBaseSelectMenuRow()],
        flags: Discord.MessageFlags.Ephemeral,
      });
    } catch (err) {
      await signalerErreur(interaction, err, {
        contexte: "/setconfig",
        message: "😵丨La configuration n'a pas pu s'ouvrir. Réessaie dans un instant.",
      });
    }
  },
};
