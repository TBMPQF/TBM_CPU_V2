// Réponse du health check (route /health d'index.js).
// Elle suit l'état réel de la connexion à Discord : 503 pendant une déconnexion, 200 une fois reconnecté.
function reponseSante(bot) {
  return bot.isReady()
    ? { code: 200, texte: "Le bot est fonctionnel" }
    : { code: 503, texte: "Le bot n'est pas prêt" };
}

module.exports = { reponseSante };
