const Discord = require("discord.js");

const STATUTS = {
  online: { texte: "🟢 En ligne", couleur: "#43b581" },
  idle: { texte: "🌙 Inactif", couleur: "#faa61a" },
  dnd: { texte: "⛔ Ne pas déranger", couleur: "#f04747" },
  offline: { texte: "⚫ Hors ligne", couleur: "#747f8d" },
};

const APPAREILS = {
  desktop: "🖥️ Ordinateur",
  mobile: "📱 Téléphone",
  web: "🌐 Navigateur",
};

module.exports = {
  name: "ping",
  description: "Affiche si une personne est connectée à Discord, et sur quel appareil.",
  longDescription: ` 🎯 **Savoir si quelqu'un est connecté** avant de le solliciter.\n\n🔎 Le statut est celui de Discord : en ligne, inactif, ne pas déranger ou hors ligne. Chaque appareil indique où la personne est connectée et son statut. Sans membre choisi, c'est ton propre statut.\n\n🤖 La latence est celle du bot vers Discord : le réseau de la personne n'est pas visible par le bot. Une personne en mode invisible apparaît hors ligne.`,
  dm: false,
  permission: "Aucune",
  options: [
    {
      type: 6,
      name: "membre",
      description: "La personne à vérifier (par défaut : toi).",
      required: false,
    },
  ],

  async execute(interaction, bot) {
    await interaction.deferReply();

    const cibleId = interaction.options.getUser("membre")?.id ?? interaction.user.id;

    // withPresences : demande le statut réel (l'intent GuildPresences est déjà activé dans index.js)
    const membre = await interaction.guild.members
      .fetch({ user: cibleId, withPresences: true })
      .catch(() => null);

    if (!membre) {
      return interaction.editReply("❌丨Cette personne n'est pas sur ce serveur.");
    }

    if (membre.user.bot) {
      return interaction.editReply(`🤖丨**${membre.displayName}** est un bot : il n'a pas de connexion à vérifier.`);
    }

    // Discord n'envoie pas de présence pour un compte hors ligne ou invisible : pas de présence = hors ligne
    const presence = membre.presence;
    const statut = STATUTS[presence?.status] ? presence.status : "offline";
    const appareils = Object.entries(presence?.clientStatus ?? {}).map(
      ([appareil, etat]) => `${APPAREILS[appareil] ?? appareil} : ${STATUTS[etat]?.texte ?? etat}`
    );
    const latence = bot.ws.ping;

    const embed = new Discord.EmbedBuilder()
      .setColor(STATUTS[statut].couleur)
      .setAuthor({ name: membre.displayName, iconURL: membre.displayAvatarURL({ size: 64 }) })
      .setTitle("🔍 Connexion")
      .addFields(
        { name: "Statut", value: STATUTS[statut].texte, inline: true },
        { name: "Latence du bot", value: latence >= 0 ? `${latence} ms` : "Indisponible", inline: true },
        { name: "Appareils", value: appareils.length ? appareils.join("\n") : "Aucun" },
      )
      .setFooter({ text: `Demandé par ${interaction.user.username}` })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  },
};
