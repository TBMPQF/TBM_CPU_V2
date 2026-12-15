// Réponse du health check (route /health d'index.js).
// Elle suit l'état réel de la connexion à Discord : 503 pendant une déconnexion, 200 une fois reconnecté.
// 503 aussi si les commandes n'ont pas pu être republiées au démarrage : le HEALTHCHECK de l'image le signale.
const { etatDemarrage } = require("./demarrage");

function reponseSante(bot) {
  if (!bot.isReady()) return { code: 503, texte: "Le bot n'est pas prêt" };
  if (etatDemarrage().commandes.erreur) {
    return { code: 503, texte: "Le bot tourne, mais les commandes n'ont pas été republiées au démarrage" };
  }
  return { code: 200, texte: "Le bot est fonctionnel" };
}

module.exports = { reponseSante };
