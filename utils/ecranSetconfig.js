// Éléments communs aux écrans de /setconfig, pour qu'ils se lisent tous pareil :
// même couleur, même ligne « 📌 Salon actuel », mêmes boutons pour le salon, Envoyer et Réinitialiser.
const { ButtonBuilder, ButtonStyle } = require("discord.js");

const COULEUR_SETCONFIG = "#b3c7ff";
const NON_DEFINI = "𝐍on défini";

// Vrai si le salon ou le rôle est réglé. « 𝐍on défini » est parfois écrit en base par une réinitialisation : ce n'est pas une valeur.
function estDefini(valeur) {
  return Boolean(valeur) && valeur !== NON_DEFINI;
}

// Une ligne d'état, par exemple « 📌 **𝐒alon actuel** : `nom` ». Sans valeur, elle affiche « 𝐍on défini ».
function ligneStatut(emoji, libelle, valeur) {
  return `${emoji} **${libelle}** : \`${estDefini(valeur) ? valeur : NON_DEFINI}\``;
}

// « Ajouter un salon » tant qu'il n'y en a pas, « Modifier le salon » ensuite.
function boutonSalon(customId, salonDefini) {
  return new ButtonBuilder()
    .setCustomId(customId)
    .setEmoji(salonDefini ? "📝" : "➕")
    .setLabel(salonDefini ? "𝐌odifier 𝐒alon" : "𝐀jouter 𝐒alon")
    .setStyle(salonDefini ? ButtonStyle.Primary : ButtonStyle.Success);
}

// « Envoyer » : grisé tant qu'il n'y a pas de salon où envoyer le message.
function boutonEnvoyer(customId, salonDefini) {
  return new ButtonBuilder()
    .setCustomId(customId)
    .setEmoji("✔️")
    .setLabel("𝐄nvoyer")
    .setStyle(ButtonStyle.Success)
    .setDisabled(!salonDefini);
}

// « Réinitialiser » : grisé quand il n'y a rien à remettre à zéro.
function boutonReinitialiser(customId, rienARemettreAZero) {
  return new ButtonBuilder()
    .setCustomId(customId)
    .setEmoji("❌")
    .setLabel("𝐑éinitialiser")
    .setStyle(ButtonStyle.Danger)
    .setDisabled(Boolean(rienARemettreAZero));
}

module.exports = { COULEUR_SETCONFIG, NON_DEFINI, estDefini, ligneStatut, boutonSalon, boutonEnvoyer, boutonReinitialiser };
