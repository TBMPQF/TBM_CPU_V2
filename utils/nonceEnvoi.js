// Nonce des envois Discord (rappel Daily, bilan hebdo). Avec enforceNonce, Discord renvoie le message déjà publié si le même
// auteur envoie de nouveau le même nonce dans les minutes qui suivent, au lieu d'en créer un second.
// discord.js relance seul un envoi qui a expiré ou reçu une erreur 5xx, alors que Discord a pu publier le message
// à la première tentative : le nonce évite alors le doublon. Discord limite le nonce à 25 caractères.
const crypto = require("crypto");

// Déterministe : les mêmes morceaux donnent le même nonce, donc une nouvelle tentative du même envoi le reprend.
function nonceEnvoi(...morceaux) {
  return crypto.createHash("sha1").update(morceaux.join(":")).digest("hex").slice(0, 24);
}

module.exports = { nonceEnvoi };
