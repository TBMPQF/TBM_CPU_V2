const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const { retirerAvertissements } = require("../../utils/casier");
const { embedModeration, envoyerJournal } = require("../../utils/journal");
const { enGras } = require("../../utils/typographie");
const { signalerErreur } = require("../../utils/erreursInteraction");

const NOMBRE_MAX = 10;

module.exports = {
  name: "retirer-avertissement",
  description: "丨𝐑etire des avertissements au casier d'un membre.",
  dm: false,
  permission: Number(PermissionFlagsBits.ModerateMembers),
  options: [
    { type: 6, name: "membre", description: "Le membre dont tu retires des avertissements.", required: true },
    // required doit être explicite : le chargeur de commandes lit ce champ pour les options facultatives.
    { type: 4, name: "nombre", description: `Combien retirer (1 par défaut, ${NOMBRE_MAX} au maximum).`, required: false },
  ],

  async execute(interaction) {
    try {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
        return await interaction.reply({
          content: "🔒丨Tu n'as pas le droit de retirer des avertissements.",
          flags: MessageFlags.Ephemeral,
        });
      }
      const utilisateur = interaction.options.getUser("membre", true);
      const nombre = interaction.options.getInteger("nombre") ?? 1;
      if (!Number.isInteger(nombre) || nombre < 1 || nombre > NOMBRE_MAX) {
        return await interaction.reply({
          content: enGras(`🔢丨Choisis un nombre entre 1 et ${NOMBRE_MAX}.`),
          flags: MessageFlags.Ephemeral,
        });
      }

      const { guild, user: auteur } = interaction;
      const resultat = await retirerAvertissements(
        { userId: utilisateur.id, guildId: guild.id },
        nombre,
        { id: auteur.id, nom: auteur.username }
      );
      if (!resultat || resultat.retires === 0) {
        return await interaction.reply({
          content: enGras("ℹ️丨Ce membre n'a aucun avertissement à retirer."),
          flags: MessageFlags.Ephemeral,
        });
      }

      await envoyerJournal(guild, embedModeration({
        titre: `↩️丨${enGras("Retrait d'avertissement")}`,
        auteur,
        couleur: "Orange",
        champs: [
          { name: "Membre", value: `${utilisateur.tag} · <@${utilisateur.id}>`, inline: true },
          { name: "Modérateur", value: `<@${auteur.id}>`, inline: true },
          { name: "Détail", value: `${resultat.avant} → ${resultat.apres} avertissement(s)`, inline: true },
        ],
      }), "avertissementsRetires");

      return await interaction.reply({
        content: enGras(`✅丨Retrait de ${resultat.retires} avertissement(s) pour ${utilisateur.tag}. Il en reste ${resultat.apres}. Un mute en cours n'est pas levé : il se lève avec le bouton d'unmute du journal.`),
        flags: MessageFlags.Ephemeral,
      });
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "/retirer-avertissement" });
    }
  },
};
