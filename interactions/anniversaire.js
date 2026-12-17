"use strict";
// Anniversaires : fenêtre pour saisir JJ/MM, suppression par le membre (commande ou bouton).
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, TextInputStyle } = require("discord.js");
const Anniversaire = require("../models/anniversaire");
const ServerConfig = require("../models/serverConfig");
const { lireDateAnniversaire } = require("../utils/anniversaire");
const { signalerErreur } = require("../utils/erreursInteraction");

const FORMULAIRE = "ANNIVERSAIRE_MODAL";
const BOUTON_SUPPRIMER = "ANNIVERSAIRE_SUPPRIMER";
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

const refuser = (interaction, contenu) => interaction.reply({ content: contenu, flags: MessageFlags.Ephemeral });
const formater = ({ jour, mois }) => `${String(jour).padStart(2, "0")} ${MOIS[mois - 1]}`;

// Fenêtre de saisie : seul le jour et le mois sont demandés.
function ouvrirFormulaireAnniversaire(interaction) {
  const fenetre = new ModalBuilder()
    .setCustomId(FORMULAIRE)
    .setTitle("Mon anniversaire")
    .addLabelComponents((libelle) =>
      libelle
        .setLabel("Date (JJ/MM)")
        .setDescription("Par exemple 12/03. Seuls le jour et le mois sont enregistrés.")
        .setTextInputComponent((champ) =>
          champ.setCustomId("date").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(5).setPlaceholder("12/03")
        )
    );
  return interaction.showModal(fenetre);
}

// Enregistrement de la date ; si aucun salon d'annonces n'est réglé, la personne est prévenue que rien ne sera publié.
async function enregistrerAnniversaire(interaction) {
  try {
    const date = lireDateAnniversaire(interaction.fields.getTextInputValue("date"));
    if (!date) return await refuser(interaction, "📅丨Date invalide : écris le jour et le mois sous la forme JJ/MM, par exemple 12/03.");

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await Anniversaire.findOneAndUpdate(
      { guildId: interaction.guildId, userId: interaction.user.id },
      { $set: { jour: date.jour, mois: date.mois } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    const config = await ServerConfig.findOne({ serverID: interaction.guildId });
    const avertissement = config?.AnnoucementChannelID
      ? ""
      : "\n⚠️丨Aucun salon d'annonces n'est réglé sur ce serveur : rien ne sera publié tant qu'un admin ne l'a pas choisi dans /setconfig.";

    return await interaction.editReply({
      content: `🎂丨Anniversaire enregistré : le ${formater(date)}. Le message sera publié ce jour-là dans le salon des annonces.${avertissement}`,
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(BOUTON_SUPPRIMER).setLabel("Supprimer mon anniversaire").setStyle(ButtonStyle.Danger)
        ),
      ],
    });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "enregistrement d'un anniversaire" });
  }
}

// Suppression de l'anniversaire de la personne qui clique, sur ce serveur uniquement.
async function supprimerAnniversaire(interaction) {
  try {
    await Anniversaire.deleteOne({ guildId: interaction.guildId, userId: interaction.user.id });
    return await interaction.update({ content: "🗑️丨Ton anniversaire a été supprimé.", components: [] });
  } catch (erreur) {
    await signalerErreur(interaction, erreur, { contexte: "suppression d'un anniversaire" });
  }
}

module.exports = { FORMULAIRE, BOUTON_SUPPRIMER, ouvrirFormulaireAnniversaire, enregistrerAnniversaire, supprimerAnniversaire };
