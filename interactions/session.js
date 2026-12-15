"use strict";
// Sessions planifiées : formulaire en modale (/session), réponses « Je viens » / « Peut-être » / « Quitter » et annulation.
const { MessageFlags, ModalBuilder, PermissionFlagsBits, TextInputStyle } = require("discord.js");
const SessionPlanifiee = require("../models/sessionPlanifiee");
const { lireQuand } = require("../utils/quand");
const {
  PLACES_MAX,
  PREFIXE_REPONSE,
  ID_ANNULER,
  horodatage,
  lirePlaces,
  embedSession,
  composantsSession,
} = require("../utils/session");
const { signalerErreur } = require("../utils/erreursInteraction");

const FORMULAIRE = "SESSION_CREER_MODAL";
const TITRE_MAX = 60;
const PRECISIONS_MAX = 200;
const REPONSES = ["viens", "peut-etre", "quitter"];
const DEJA_PREVUE = "🎮丨Tu as déjà une session prévue ou en cours : annule-la avant d'en planifier une autre.";

const peutGerer = (interaction) => Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
const refuser = (interaction, contenu) => interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral });

// Un champ facultatif que la modale n'a pas renvoyé est lu comme vide.
function valeurChamp(interaction, identifiant) {
  try {
    return interaction.fields.getTextInputValue(identifiant) ?? "";
  } catch {
    return "";
  }
}

// Fenêtre de planification : titre, date, places et précisions (ces deux derniers facultatifs).
function ouvrirFormulaireSession(interaction) {
  const fenetre = new ModalBuilder()
    .setCustomId(FORMULAIRE)
    .setTitle("Planifier une session")
    .addLabelComponents(
      (libelle) =>
        libelle.setLabel("Titre").setTextInputComponent((champ) =>
          champ.setCustomId("titre").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(TITRE_MAX).setPlaceholder("Ranked")
        ),
      (libelle) =>
        libelle
          .setLabel("Quand")
          .setDescription("Par exemple « ce soir 21h », « demain 20h30 » ou « 12/12 21:00 » (heure de Paris).")
          .setTextInputComponent((champ) => champ.setCustomId("quand").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40)),
      (libelle) =>
        libelle
          .setLabel("Places")
          .setDescription(`De 2 à ${PLACES_MAX}, ou vide pour sans limite.`)
          .setTextInputComponent((champ) => champ.setCustomId("places").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(2)),
      (libelle) =>
        libelle
          .setLabel("Précisions")
          .setDescription("Facultatif : mode de jeu, vocal, niveau…")
          .setTextInputComponent((champ) =>
            champ.setCustomId("precisions").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(PRECISIONS_MAX)
          )
    );
  return interaction.showModal(fenetre);
}

// Publication de la session dans le salon. Une saisie invalide répond sans rien créer.
async function creerSession(interaction, maintenant = Date.now()) {
  try {
    const titre = valeurChamp(interaction, "titre").trim();
    const precisions = valeurChamp(interaction, "precisions").trim();
    const quand = lireQuand(valeurChamp(interaction, "quand"), maintenant);
    const places = lirePlaces(valeurChamp(interaction, "places"));

    if (!titre) return await refuser(interaction, "📝丨Le titre ne peut pas être vide.");
    if (quand.erreur) return await refuser(interaction, `📅丨${quand.erreur}`);
    if (places === null) {
      return await refuser(interaction, `👥丨Les places doivent être un nombre de 2 à ${PLACES_MAX}, ou rien pour sans limite.`);
    }

    const dejaPrevue = await SessionPlanifiee.findOne({
      guildId: interaction.guildId,
      organisateurId: interaction.user.id,
      termine: false,
    });
    if (dejaPrevue) {
      return await refuser(interaction, DEJA_PREVUE);
    }

    const salon = interaction.channel;
    if (!salon) throw new Error("Salon introuvable pour publier la session.");

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { debut } = quand;
    const apercu = {
      titre,
      precisions,
      debut,
      places: places.places,
      organisateurId: interaction.user.id,
      viens: [],
      peutEtre: [],
      termine: false,
      annulee: false,
    };
    const message = await salon.send({ embeds: [embedSession(apercu)], components: composantsSession(apercu) });

    try {
      await SessionPlanifiee.create({
        messageId: message.id,
        channelId: salon.id,
        guildId: interaction.guildId,
        organisateurId: interaction.user.id,
        titre,
        precisions,
        debut,
        places: places.places,
      });
    } catch (erreur) {
      // Sans enregistrement, la session ne recevrait ni rappel ni clôture : on retire le message publié.
      await message.delete().catch(() => null);
      // Deux demandes simultanées : la base refuse la seconde (une seule session ouverte par organisateur).
      if (erreur?.code === 11000) return await interaction.editReply({ content: DEJA_PREVUE });
      throw erreur;
    }

    return await interaction.editReply({ content: `🎮丨Session publiée dans ${salon} : ${horodatage(debut, "R")}.` });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "planification d'une session" });
  }
}

// Ce que la réponse change dans la session : ajout dans une liste et retrait de l'autre, ou retrait des deux.
function modificationPour(reponse, identifiant) {
  if (reponse === "viens") return { $addToSet: { viens: identifiant }, $pull: { peutEtre: identifiant } };
  if (reponse === "peut-etre") return { $addToSet: { peutEtre: identifiant }, $pull: { viens: identifiant } };
  return { $pull: { viens: identifiant, peutEtre: identifiant } };
}

// Réponse à la session. Un membre n'est jamais dans les deux listes à la fois.
async function repondreSession(interaction) {
  try {
    const reponse = interaction.customId.slice(PREFIXE_REPONSE.length);
    if (!REPONSES.includes(reponse)) return await refuser(interaction, "🏁丨Cette réponse n'existe pas.");

    const identifiant = interaction.user.id;
    const session = await SessionPlanifiee.findOne({ messageId: interaction.message.id });
    if (!session || session.termine) return await refuser(interaction, "🏁丨Cette session est terminée.");
    if (session.debut <= new Date()) return await refuser(interaction, "🏁丨Cette session a déjà commencé.");

    const filtre = { _id: session._id, termine: false, debut: { $gt: new Date() } };
    // Une place ne se prend que s'il en reste. La condition est dans la mise à jour elle-même : deux clics
    // simultanés ne peuvent pas dépasser la limite.
    if (reponse === "viens" && !session.viens.includes(identifiant)) {
      filtre.$or = [{ places: null }, { $expr: { $lt: [{ $size: "$viens" }, "$places"] } }];
    }
    const mise = await SessionPlanifiee.findOneAndUpdate(filtre, modificationPour(reponse, identifiant), { returnDocument: 'after' });
    if (!mise) {
      const complete =
        reponse === "viens" && session.places && session.viens.length >= session.places && !session.viens.includes(identifiant);
      return await refuser(
        interaction,
        complete ? "👥丨Cette session est complète : tu peux répondre « Peut-être »." : "🏁丨Cette session n'accepte plus de réponses."
      );
    }
    return await interaction.update({ embeds: [embedSession(mise)], components: composantsSession(mise) });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "réponse à une session" });
  }
}

// Annulation : par l'organisateur, ou par une personne qui gère les messages. La session est close, son message mis à jour.
async function annulerSession(interaction) {
  try {
    const session = await SessionPlanifiee.findOne({ messageId: interaction.message.id });
    if (!session || session.termine) return await refuser(interaction, "🏁丨Cette session est déjà terminée.");
    if (session.organisateurId !== interaction.user.id && !peutGerer(interaction)) {
      return await refuser(interaction, "🔒丨Seul l'organisateur de la session peut l'annuler.");
    }

    const annulee = await SessionPlanifiee.findOneAndUpdate(
      { _id: session._id, termine: false },
      { $set: { termine: true, annulee: true } },
      { returnDocument: 'after' }
    );
    if (!annulee) return await refuser(interaction, "🏁丨Cette session est déjà terminée.");
    return await interaction.update({ embeds: [embedSession(annulee)], components: composantsSession(annulee) });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "annulation d'une session" });
  }
}

module.exports = {
  FORMULAIRE,
  PREFIXE_REPONSE,
  ID_ANNULER,
  ouvrirFormulaireSession,
  creerSession,
  repondreSession,
  annulerSession,
};
