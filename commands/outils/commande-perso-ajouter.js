const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { ajouterCommande } = require("../../utils/commandesPersonnalisees");

module.exports = {
  name: "commande-perso-ajouter",
  description: "Ajoute une réponse automatique : le bot répond quand un message correspond au déclencheur.",
  longDescription: `💬 **Réponse automatique** : quand un message correspond au déclencheur, le bot répond avec le texte choisi.\n\n🔎 Trois types de correspondance : **exact** (le message est identique, par défaut), **commence** (le message commence par le déclencheur) et **contient** (le déclencheur apparaît dans le message). La casse et les espaces sont ignorés.\n\n🛡️ Anti-spam : une même réponse n'est pas renvoyée plus d'une fois par membre toutes les 10 secondes, ni plus d'une fois par salon toutes les 3 secondes. Le bot n'ignore pas les autres bots, mais ne répond jamais à un bot. Aucune mention n'est notifiée.\n\n🔒 Réservé aux membres qui peuvent gérer le serveur. Maximum 25 commandes par serveur.`,
  dm: false,
  permission: Number(PermissionFlagsBits.ManageGuild),
  options: [
    {
      type: 3,
      name: "declencheur",
      description: "Le texte qui déclenche la réponse (3 à 100 caractères)",
      required: true,
    },
    {
      type: 3,
      name: "reponse",
      description: "Ce que le bot répond (500 caractères maximum)",
      required: true,
    },
    {
      type: 3,
      name: "type",
      description: "exact (par défaut), commence ou contient",
      required: false,
    },
  ],

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "❌丨Cette commande est réservée aux membres qui peuvent gérer le serveur.", flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const resultat = await ajouterCommande(interaction.guild.id, {
      declencheur: interaction.options.getString("declencheur"),
      reponse: interaction.options.getString("reponse"),
      typeDeclenchement: interaction.options.getString("type") ?? "exact",
      auteurID: interaction.user.id,
    });

    if (!resultat.ok) {
      return interaction.editReply({ content: `❌丨Commande refusée : ${resultat.erreur}` });
    }
    return interaction.editReply({
      content: resultat.remplacee ? "✅丨Commande personnalisée mise à jour." : "✅丨Commande personnalisée ajoutée.",
    });
  },
};
