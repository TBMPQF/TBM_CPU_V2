// Écran Log de /setconfig : le texte de la catégorie, le salon, le nombre de journaux actifs et les composants.
// Le même écran sert à l'ouverture et après chaque modification, pour que le compteur reste juste.
const { EmbedBuilder } = require("discord.js");
const { construireComposantsLog } = require("./menuSetconfig");
const { JOURNAUX, MENUS_JOURNAUX, journalActif } = require("./journal");

// Les champs viennent de la configuration du serveur, ou de la liste de journaux coupés qu'on vient d'enregistrer.
function construireEcranLog({ logChannelID = null, logChannelName = null, journauxDesactives = [] } = {}) {
  const hasLogChannel = Boolean(logChannelID && logChannelName && logChannelName !== "𝐍on défini");
  const journauxActifs = JOURNAUX.filter((journal) => journalActif({ journauxDesactives }, journal.cle)).length;
  // Un compteur par thème : on voit d'un coup d'œil dans quel menu il reste des journaux coupés.
  const parTheme = MENUS_JOURNAUX.map((theme) => {
    const actifs = theme.cles.filter((cle) => journalActif({ journauxDesactives }, cle)).length;
    return `${theme.emoji} **${theme.titre}** : \`${actifs} sur ${theme.cles.length}\``;
  }).join(" · ");

  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration 𝐋og丨`")
    .setDescription(
      [
        "📜丨**𝐁ienvenue dans le journal des secrets bien gardés !**",
        "",
        "- **𝐃aily ?** 𝐂'est ici qu'on les note !",
        "- **𝐃éparts du serveur ?** 𝐎h, on s'en souvient bien !",
        "- **𝐒uggestions ?** Tableau de post-it 💡",
        "- **𝐒ilences forcés ?** Tout est noté 🤫",
        "- **𝐄rreurs ?** 𝐔n fil ERROR, mis à jour toutes les 5 h 🛠️",
        "- **𝐉ournaux ?** 𝐑angés par thème : coche ceux que tu veux garder, décoche les autres 🎛️",
        "",
        `📌 **𝐒alon actuel** : \`${logChannelName || "𝐍on défini"}\``,
        `📊 **𝐉ournaux actifs** : \`${journauxActifs} sur ${JOURNAUX.length}\``,
        parTheme,
      ].join("\n")
    )
    .setThumbnail("https://i.postimg.cc/ZKGSMjhv/Capture.png")
    .setColor("#b3c7ff");

  return { embeds: [embed], components: construireComposantsLog(hasLogChannel, journauxDesactives) };
}

module.exports = { construireEcranLog };
