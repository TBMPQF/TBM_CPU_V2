// Un menu déroulant garde le choix affiché tant que son message n'a pas été redessiné.
// Cette fonction redessine le message avec ses mêmes composants, sans choix : le menu revient à sa version de base.
// À utiliser quand la réponse ne réécrit pas le message (réponse éphémère, panneau public).
// Les menus de /setconfig sont éphémères : ils se redessinent avec update(), pas besoin de cette fonction.
function reinitialiserMenu(interaction) {
  const composants = interaction.message?.components?.map((ligne) => ligne.toJSON()) ?? [];
  if (composants.length === 0) return Promise.resolve(null);
  return interaction.message.edit({ components: composants }).catch(() => null);
}

module.exports = { reinitialiserMenu };
