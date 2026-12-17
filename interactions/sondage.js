"use strict";
// Sondages : formulaire en modale (/sondage) et vote par bouton. Un vote se change ou se retire tant que le sondage est ouvert.
const { MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputStyle } = require("discord.js");
const Sondage = require("../models/sondage");
const { lireDuree } = require("../utils/duree");
const { embedSondage, composantsSondage, lireOptions, OPTIONS_MAX } = require("../utils/sondage");
const { signalerErreur } = require("../utils/erreursInteraction");

const FORMULAIRE = "SONDAGE_CREER_MODAL";
const PREFIXE_VOTE = "SONDAGE_VOTER_";
const DUREE_PAR_DEFAUT = "24h";

const peutGerer = (interaction) => Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
const refuser = (interaction, contenu) => interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral });

// Fenêtre de création : la question, les réponses (une par ligne) et la durée.
function ouvrirFormulaireSondage(interaction) {
  const fenetre = new ModalBuilder()
    .setCustomId(FORMULAIRE)
    .setTitle("Lancer un sondage")
    .addLabelComponents(
      (libelle) =>
        libelle.setLabel("Question").setTextInputComponent((champ) =>
          champ.setCustomId("question").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200)
        ),
      (libelle) =>
        libelle
          .setLabel("Réponses")
          .setDescription(`Une par ligne, de 2 à ${OPTIONS_MAX}.`)
          .setTextInputComponent((champ) =>
            champ
              .setCustomId("reponses")
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(450)
              .setPlaceholder("Oui\nNon\nPeut-être")
          ),
      (libelle) =>
        libelle
          .setLabel("Durée")
          .setDescription("Par exemple 30min, 2h ou 1j 12h (de 1 minute à 30 jours).")
          .setTextInputComponent((champ) =>
            champ.setCustomId("duree").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setValue(DUREE_PAR_DEFAUT)
          )
    );
  return interaction.showModal(fenetre);
}

// Publication du sondage dans le salon ; les erreurs de saisie répondent sans rien créer.
async function creerSondage(interaction) {
  try {
    if (!peutGerer(interaction)) return await refuser(interaction, "🔒丨Tu n'as pas le droit de lancer un sondage.");

    const question = interaction.fields.getTextInputValue("question").trim();
    const options = lireOptions(interaction.fields.getTextInputValue("reponses"));
    const duree = lireDuree(interaction.fields.getTextInputValue("duree"));

    if (!question) return await refuser(interaction, "📝丨La question ne peut pas être vide.");
    if (options === null) {
      return await refuser(
        interaction,
        `📝丨Il faut entre 2 et ${OPTIONS_MAX} réponses, une par ligne : 80 caractères au plus, sans doublon.`
      );
    }
    if (duree === null) {
      return await refuser(interaction, "⏱️丨Durée invalide : utilise par exemple `30min`, `2h` ou `1j 12h` (entre 1 minute et 30 jours).");
    }

    const salon = interaction.channel;
    if (!salon) throw new Error("Salon introuvable pour publier le sondage.");

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const finAt = new Date(Date.now() + duree);
    const apercu = { question, options, finAt, votes: new Map(), termine: false };
    const message = await salon.send({ embeds: [embedSondage(apercu)], components: composantsSondage(apercu) });

    try {
      await Sondage.create({
        messageId: message.id,
        channelId: salon.id,
        guildId: interaction.guildId,
        auteurId: interaction.user.id,
        question,
        options,
        finAt,
      });
    } catch (erreur) {
      // Sans enregistrement, le sondage ne pourrait jamais se clore : on le retire.
      await message.delete().catch(() => null);
      throw erreur;
    }

    return await interaction.editReply({
      content: `📊丨Sondage publié dans ${salon} : fin <t:${Math.floor(finAt.getTime() / 1000)}:R>.`,
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "lancement d'un sondage" });
  }
}

// Vote : un clic sur une réponse la choisit ; un second clic sur la même réponse retire le vote.
async function voterSondage(interaction) {
  try {
    const indice = Number(interaction.customId.slice(PREFIXE_VOTE.length));
    const sondage = await Sondage.findOne({ messageId: interaction.message.id });
    const valide = Number.isInteger(indice) && sondage && indice >= 0 && indice < sondage.options.length;
    if (!valide || sondage.termine || sondage.finAt <= new Date()) {
      return await refuser(interaction, "🏁丨Ce sondage est terminé.");
    }

    const identifiant = interaction.user.id;
    const retirer = sondage.votes.get(identifiant) === indice;
    const modification = retirer
      ? { $unset: { [`votes.${identifiant}`]: "" } }
      : { $set: { [`votes.${identifiant}`]: indice } };
    // La condition de fin est répétée dans la mise à jour : un vote arrivé après la clôture ne compte pas.
    const mise = await Sondage.findOneAndUpdate(
      { _id: sondage._id, termine: false, finAt: { $gt: new Date() } },
      modification,
      { returnDocument: 'after' }
    );
    if (!mise) return await refuser(interaction, "🏁丨Ce sondage est terminé.");

    await interaction.update({ embeds: [embedSondage(mise)], components: composantsSondage(mise) });
    return await interaction.followUp({
      content: retirer ? "↩️丨Ton vote est retiré." : `🗳️丨Ton vote pour « ${sondage.options[indice]} » est enregistré.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "vote à un sondage" });
  }
}

module.exports = { FORMULAIRE, PREFIXE_VOTE, ouvrirFormulaireSondage, creerSondage, voterSondage };
