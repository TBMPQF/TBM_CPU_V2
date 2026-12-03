// Activité du bot : rotation de messages, remplacée par le score du PSG pendant ses matchs.
const { ActivityType } = require("discord.js");

const PERIODE_ROTATION_MS = 30 * 1000;
const INDEX_SERVEURS = 1; // affiche le nombre de serveurs
const INDEX_MEMBRES = 18; // affiche le nombre de membres

const activites = [
  { name: "🎮 𝐀pex 𝐋egends", type: ActivityType.Playing },
  { name: "", state: "", type: ActivityType.Custom },
  { name: "S'entraine au padel", state: "S'entraine au padel", type: ActivityType.Custom },
  { name: "Cuit des pâtes", state: "Cuit des pâtes", type: ActivityType.Custom },
  { name: "Cherche le bouton mute", state: "Cherche le bouton mute", type: ActivityType.Custom },
  { name: "Carry son équipe", state: "Carry son équipe", type: ActivityType.Custom },
  { name: "Spam des émotes", state: "Spam des émotes", type: ActivityType.Custom },
  { name: "Perd un duel qu'il maîtrisait", state: "Perd un duel qu'il maîtrisait", type: ActivityType.Custom },
  { name: "Fait semblant de travailler", state: "Fait semblant de travailler", type: ActivityType.Custom },
  { name: "Oublie pourquoi il est là", state: "Oublie pourquoi il est là", type: ActivityType.Custom },
  { name: "Lag mentalement", state: "Lag mentalement", type: ActivityType.Custom },
  { name: "Rage silencieusement", state: "Rage silencieusement", type: ActivityType.Custom },
  { name: "Attend que ça passe", state: "Attend que ça passe", type: ActivityType.Custom },
  { name: "Réfléchit trop longtemps", state: "Réfléchit trop longtemps", type: ActivityType.Custom },
  { name: "Gagne de l'XP imaginaire", state: "Gagne de l'XP imaginaire", type: ActivityType.Custom },
  { name: "Écrit puis efface son message", state: "Écrit puis efface son message", type: ActivityType.Custom },
  { name: "Regarde le chat sans répondre", state: "Regarde le chat sans répondre", type: ActivityType.Custom },
  { name: "A une idée géniale (presque)", state: "A une idée géniale (presque)", type: ActivityType.Custom },
  { name: "", state: "", type: ActivityType.Custom },
];

let indexActivite = 0;
let texteMatch = null; // rempli pendant un match : la rotation se met alors en pause

function appliquer(bot, activite) {
  if (!bot.user) return;
  bot.user.setPresence({ activities: [activite], status: "dnd" });
}

function tourner(bot) {
  if (texteMatch !== null) return;

  const activite = activites[indexActivite];
  if (indexActivite === INDEX_SERVEURS) {
    activite.name = `🌐丨${bot.guilds.cache.size} 𝐒erveurs`;
    activite.state = activite.name;
  }
  if (indexActivite === INDEX_MEMBRES) {
    const totalMembres = bot.guilds.cache.reduce((total, serveur) => total + serveur.memberCount, 0);
    activite.name = `👥丨${totalMembres} 𝐌embres`;
    activite.state = activite.name;
  }

  appliquer(bot, activite);
  indexActivite = (indexActivite + 1) % activites.length;
}

function demarrerActivite(bot) {
  setInterval(() => tourner(bot), PERIODE_ROTATION_MS);
}

function afficherActiviteMatch(bot, texte) {
  texteMatch = texte;
  appliquer(bot, { name: texte, state: texte, type: ActivityType.Custom });
}

// Fin du match : la rotation reprend tout de suite.
function effacerActiviteMatch(bot) {
  texteMatch = null;
  tourner(bot);
}

module.exports = { demarrerActivite, afficherActiviteMatch, effacerActiviteMatch };
