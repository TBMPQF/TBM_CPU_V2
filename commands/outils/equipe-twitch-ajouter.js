const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ajouterEquipe } = require("../../utils/equipesTwitch");

module.exports = {
  name: "equipe-twitch-ajouter",
  description: "Annonce dans un salon les membres d'une équipe Twitch qui passent en direct.",
  longDescription: `🟣 **Alertes des équipes Twitch.**\n\n• Donne le nom de l'équipe Twitch, ou son lien twitch.tv/team/…\n• Une annonce par direct d'un membre de l'équipe, dans le salon choisi (ce salon par défaut).\n• Le premier passage est silencieux : ce qui est déjà en direct n'est pas annoncé. Aucune mention n'est notifiée.\n• Les membres sont relus toutes les 30 minutes. Un membre déjà suivi comme streamer sur ce serveur n'est pas annoncé deux fois.\n• Maximum 5 équipes par serveur.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [
    {
      type: 3,
      name: "equipe",
      description: "Nom de l'équipe Twitch, ou son lien twitch.tv/team/…",
      required: true,
    },
    {
      type: 7,
      name: "salon",
      description: "Salon où publier les annonces (par défaut : ce salon)",
      required: false,
    },
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const salon = interaction.options.getChannel("salon") ?? interaction.channel;
    if (!salon?.isTextBased?.()) {
      return interaction.editReply({ content: "❌丨Les annonces ne peuvent être publiées que dans un salon textuel." });
    }

    // Chargé à l'exécution : le module Twitch n'est lu que lorsque la commande sert.
    const { lireEquipeTwitch } = require("../../twitch");
    const resultat = await ajouterEquipe({
      serverID: interaction.guild.id,
      saisie: interaction.options.getString("equipe"),
      salonID: salon.id,
      lire: lireEquipeTwitch,
    });
    if (!resultat.ok) {
      return interaction.editReply({ content: `❌丨Équipe refusée : ${resultat.erreur}` });
    }
    return interaction.editReply({
      content: `✅丨Équipe **${resultat.nomAffiche}** suivie (${resultat.membres} membre(s)) : les directs partent dans <#${salon.id}>. Ce qui est déjà en direct ne sera pas annoncé.`,
    });
  },
};
