// Réponse du health check (route /health d'index.js).
// Elle suit l'état réel de la connexion à Discord : 503 pendant une déconnexion, 200 une fois reconnecté.
// 503 aussi si les commandes n'ont pas pu être publiées au démarrage (erreur globale) : le HEALTHCHECK de l'image le signale.
// Un serveur sans commandes à jour ne fait pas passer /health au rouge : le texte en donne le nombre.
const { etatDemarrage } = require("./demarrage");

function reponseSante(bot) {
  if (!bot.isReady()) return { code: 503, texte: "Le bot n'est pas prêt" };
  const { commandes } = etatDemarrage();
  if (commandes.erreur) {
    return { code: 503, texte: "Le bot tourne, mais les commandes n'ont pas été republiées au démarrage" };
  }
  if (commandes.serveursSansCommandes > 0) {
    const pluriel = commandes.serveursSansCommandes > 1 ? "s" : "";
    return {
      code: 200,
      texte: `Le bot est fonctionnel, mais les commandes ne sont pas à jour sur ${commandes.serveursSansCommandes} serveur${pluriel}`,
    };
  }
  return { code: 200, texte: "Le bot est fonctionnel" };
}

module.exports = { reponseSante };
