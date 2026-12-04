// Signale une erreur à la personne qui a déclenché l'interaction (bouton, menu, commande) et la journalise :
// le message part dans le rapport d'erreurs du salon Log.
const { MessageFlags } = require("discord.js");

const MESSAGE_PAR_DEFAUT = "😵丨Une erreur est survenue. Réessaie dans un instant ; si elle revient, contacte `tbmpqf`.";

// Si l'interaction a déjà reçu une réponse ou a été différée, le message part en suivi ; sinon, il sert de réponse.
async function signalerErreur(interaction, erreur, { contexte = "Interaction", message = MESSAGE_PAR_DEFAUT } = {}) {
  console.error(`[${contexte}] ${erreur?.stack ?? erreur}`);
  if (!interaction || typeof interaction.reply !== "function") return;

  const contenu = { content: message, flags: MessageFlags.Ephemeral };
  try {
    if (interaction.replied || interaction.deferred) await interaction.followUp(contenu);
    else await interaction.reply(contenu);
  } catch (echec) {
    console.error(`[${contexte}] Message d'erreur impossible à afficher : ${echec?.message ?? echec}`);
  }
}

module.exports = { signalerErreur, MESSAGE_PAR_DEFAUT };
