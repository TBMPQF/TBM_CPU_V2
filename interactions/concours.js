"use strict";
// Concours : formulaire en modale (/concours), participation par bouton et relance du tirage par un modérateur.
// Aucun message n'est attendu dans le salon : tout passe par des fenêtres et des boutons.
const { MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputStyle } = require("discord.js");
const Concours = require("../models/concours");
const { embedConcours, composantsConcours, lireDuree, lireNombreGagnants, tirerGagnants } = require("../utils/concours");
const { signalerErreur } = require("../utils/erreursInteraction");
const { enGras } = require("../utils/typographie");

const FORMULAIRE = "CONCOURS_CREER_MODAL";

const peutGerer = (interaction) => Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
const refuser = (interaction, contenu) => interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral });
const mentions = (identifiants) => identifiants.map((identifiant) => `<@${identifiant}>`).join(", ");

// Fenêtre de configuration : titre, lot, durée, nombre de gagnants et rôle requis facultatif.
function ouvrirFormulaireConcours(interaction) {
  const fenetre = new ModalBuilder()
    .setCustomId(FORMULAIRE)
    .setTitle("Lancer un concours")
    .addLabelComponents(
      (libelle) =>
        libelle.setLabel("Titre").setTextInputComponent((champ) =>
          champ.setCustomId("titre").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)
        ),
      (libelle) =>
        libelle.setLabel("Lot").setTextInputComponent((champ) =>
          champ.setCustomId("lot").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(300)
        ),
      (libelle) =>
        libelle
          .setLabel("Durée")
          .setDescription("Par exemple 30min, 2h ou 1j 12h (de 1 minute à 30 jours).")
          .setTextInputComponent((champ) =>
            champ.setCustomId("duree").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setPlaceholder("2h")
          ),
      (libelle) =>
        libelle
          .setLabel("Nombre de gagnants")
          .setDescription("Un nombre de 1 à 10.")
          .setTextInputComponent((champ) =>
            champ.setCustomId("gagnants").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue("1")
          ),
      (libelle) =>
        libelle
          .setLabel("Rôle requis (facultatif)")
          .setDescription("Seuls les membres avec ce rôle peuvent participer.")
          .setRoleSelectMenuComponent((menu) => menu.setCustomId("role").setPlaceholder("Aucun rôle requis").setRequired(false))
    );
  return interaction.showModal(fenetre);
}

// Lecture du formulaire : les erreurs de saisie répondent sans rien créer ; sinon le concours est publié dans le salon.
async function creerConcours(interaction) {
  try {
    if (!peutGerer(interaction)) return await refuser(interaction, "🔒丨Tu n'as pas le droit de lancer un concours.");

    const titre = interaction.fields.getTextInputValue("titre").trim();
    const lot = interaction.fields.getTextInputValue("lot").trim();
    const duree = lireDuree(interaction.fields.getTextInputValue("duree"));
    const nombreGagnants = lireNombreGagnants(interaction.fields.getTextInputValue("gagnants"));
    let roleRequisId = null;
    try {
      // Le select facultatif peut être absent de la soumission : on considère alors qu'il n'y a pas de rôle requis.
      const roles = interaction.fields.getSelectedRoles("role", false);
      roleRequisId = roles ? ([...roles.values()][0]?.id ?? null) : null;
    } catch {
      roleRequisId = null;
    }

    if (!titre || !lot) return await refuser(interaction, "📝丨Le titre et le lot ne peuvent pas être vides.");
    if (duree === null) {
      return await refuser(interaction, "⏱️丨Durée invalide : utilise par exemple `30min`, `2h` ou `1j 12h` (entre 1 minute et 30 jours).");
    }
    if (nombreGagnants === null) return await refuser(interaction, "🎁丨Le nombre de gagnants doit être compris entre 1 et 10.");

    const salon = interaction.channel;
    if (!salon) throw new Error("Salon introuvable pour publier le concours.");

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const finAt = new Date(Date.now() + duree);
    const apercu = { titre, lot, roleRequisId, finAt, nombreGagnants, participants: [], gagnants: [], termine: false };
    const message = await salon.send({ embeds: [embedConcours(apercu)], components: composantsConcours(apercu) });

    try {
      await Concours.create({
        messageId: message.id,
        channelId: salon.id,
        guildId: interaction.guildId,
        auteurId: interaction.user.id,
        titre,
        lot,
        roleRequisId,
        nombreGagnants,
        finAt,
      });
    } catch (erreur) {
      // Sans enregistrement, le message ne pourrait jamais se terminer : on le retire.
      await message.delete().catch(() => null);
      throw erreur;
    }

    return await interaction.editReply({
      content: `🎉丨Concours lancé dans ${salon} : fin <t:${Math.floor(finAt.getTime() / 1000)}:R>.`,
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "lancement d'un concours" });
  }
}

// Participation : un clic inscrit la personne, un second clic la retire. Le rôle requis est vérifié avant.
async function participerConcours(interaction) {
  try {
    const concours = await Concours.findOne({ messageId: interaction.message.id });
    if (!concours || concours.termine || concours.finAt <= new Date()) {
      return await refuser(interaction, "🏁丨Ce concours est terminé.");
    }

    if (concours.roleRequisId) {
      const membre = interaction.member?.roles?.cache ? interaction.member : await interaction.guild.members.fetch(interaction.user.id);
      if (!membre.roles.cache.has(concours.roleRequisId)) {
        return await refuser(interaction, `🔒丨Il faut avoir le rôle <@&${concours.roleRequisId}> pour participer.`);
      }
    }

    const dejaInscrit = concours.participants.includes(interaction.user.id);
    // La condition de fin est répétée dans la mise à jour : un clic arrivé après la fin ne compte pas.
    const mise = await Concours.findOneAndUpdate(
      { _id: concours._id, termine: false, finAt: { $gt: new Date() } },
      dejaInscrit ? { $pull: { participants: interaction.user.id } } : { $addToSet: { participants: interaction.user.id } },
      { returnDocument: 'after' }
    );
    if (!mise) return await refuser(interaction, "🏁丨Ce concours est terminé.");

    await interaction.update({ embeds: [embedConcours(mise)], components: composantsConcours(mise) });
    return await interaction.followUp({
      content: dejaInscrit ? "↩️丨Tu ne participes plus à ce concours." : "🎉丨Tu participes au concours, bonne chance !",
      flags: MessageFlags.Ephemeral,
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "participation à un concours" });
  }
}

// Relance du tirage : réservée aux personnes qui peuvent gérer les messages. Les gagnants précédents sont écartés si possible.
async function relancerTirage(interaction) {
  try {
    if (!peutGerer(interaction)) return await refuser(interaction, "🔒丨Seul un modérateur peut relancer le tirage.");

    const concours = await Concours.findOne({ messageId: interaction.message.id, termine: true });
    if (!concours) return await refuser(interaction, "🏁丨Ce concours n'est pas encore terminé.");
    if (!concours.participants.length) return await refuser(interaction, "😢丨Personne n'a participé à ce concours.");

    const nouveaux = tirerGagnants(concours.participants, concours.nombreGagnants, { exclus: concours.gagnants });
    const mise = await Concours.findOneAndUpdate(
      { _id: concours._id },
      { $set: { gagnants: nouveaux }, $inc: { tirages: 1 } },
      { returnDocument: 'after' }
    );

    await interaction.reply({
      content: `🔁丨${enGras("Nouveau tirage")} : ${mentions(nouveaux)}. ${enGras("Félicitations")} !`,
      allowedMentions: { users: nouveaux },
    });
    return await interaction.message.edit({ embeds: [embedConcours(mise)], components: composantsConcours(mise) });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "relance d'un concours" });
  }
}

module.exports = { FORMULAIRE, ouvrirFormulaireConcours, creerConcours, participerConcours, relancerTirage };
