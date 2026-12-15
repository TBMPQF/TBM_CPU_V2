// Envoi Discord vérifié (rappel Daily, bilan hebdo). Un envoi peut échouer alors que Discord a publié le message :
// la réponse se perd, ou le délai est dépassé. Avant de considérer l'envoi comme raté, on cherche dans le salon le message
// du bot : même nonce, ou message créé pendant l'envoi qui correspond. S'il existe, il tient lieu d'envoi réussi, et
// l'envoi n'est pas repris (sinon le passage suivant publierait un second message, avec un autre nonce).
const MARGE_MS = 60 * 1000; // tolérance pour une horloge décalée, ou un message créé juste avant l'appel
const NOMBRE_MESSAGES_VERIFIES = 50;

// Message du bot déjà présent dans le salon, ou null.
async function retrouverMessage(salon, botID, { nonce, depuis, correspond }) {
  const messages = await salon.messages.fetch({ limit: NOMBRE_MESSAGES_VERIFIES });
  return (
    [...messages.values()].find(
      (message) =>
        message.author?.id === botID &&
        ((nonce !== undefined && message.nonce === nonce) ||
          (message.createdTimestamp >= depuis - MARGE_MS && correspond(message)))
    ) ?? null
  );
}

// Envoie le message. Renvoie le message envoyé, ou le message du bot déjà publié si l'envoi a échoué après sa publication.
// `correspond` reconnaît le message attendu (titre ou description de l'embed), au cas où Discord ne renvoie pas le nonce.
async function envoyerVerifie(salon, options, { botID, correspond }) {
  const depuis = Date.now();
  try {
    return await salon.send(options);
  } catch (erreur) {
    const trouve = await retrouverMessage(salon, botID, { nonce: options.nonce, depuis, correspond }).catch(() => null);
    if (!trouve) throw erreur;
    // Erreur signalée à l'administrateur : Discord a publié le message malgré l'échec de l'envoi.
    console.error(`[ENVOI] Erreur après publication : le message ${trouve.id} est déjà dans le salon, pas de nouvel envoi.`, erreur);
    return trouve;
  }
}

module.exports = { envoyerVerifie };
