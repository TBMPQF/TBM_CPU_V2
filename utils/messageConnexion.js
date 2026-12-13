// Message « Je viens tout juste de me connecter » du salon des logs. À chaque démarrage, l'ancien message est retiré et un
// nouveau est envoyé. Si le commit a changé depuis le démarrage précédent, le footer porte la mention « NEW ». L'identifiant
// du message et le commit annoncé sont gardés dans la configuration du serveur (connexionMessageID, connexionCommit).
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { journalActif } = require("./journal");
const { journaliserErreur } = require("./erreurs");

const TEXTE_CONNEXION = "**Je viens tout juste de me connecter. :warning:**";
const MENTION_NOUVEAU = "🆕 NEW";

function construireEmbedConnexion(origine, commit, nouveau = false) {
  const footer = `丨${origine} · Commit ${commit}${nouveau ? ` · ${MENTION_NOUVEAU}` : ""}`;
  return new EmbedBuilder()
    .setDescription(TEXTE_CONNEXION)
    .setColor("White")
    .setFooter({ text: footer })
    .setTimestamp();
}

function estMessageConnexion(message, botId) {
  return message?.author?.id === botId && message.embeds?.[0]?.description === TEXTE_CONNEXION;
}

// Le commit est « nouveau » quand il diffère de celui du démarrage précédent. Au tout premier démarrage, il n'y a rien à comparer.
function estNouveauCommit(configuration, commit) {
  return Boolean(configuration?.connexionCommit) && configuration.connexionCommit !== commit;
}

// Renvoie « desactive » ou « envoye ». L'ancien message enregistré est retiré, même au-delà des 100 derniers messages du salon,
// ainsi que les messages de connexion récents (anciens doublons).
async function publierMessageConnexion({ salon, serverID, botId, configuration, origine, commit }) {
  if (!journalActif(configuration, "connexion")) return "desactive";

  const enregistre = configuration?.connexionMessageID
    ? await salon.messages.fetch(configuration.connexionMessageID).catch(() => null)
    : null;
  const recents = await salon.messages.fetch({ limit: 100 }).then((lot) => [...lot.values()]).catch(() => []);

  const anciens = new Map();
  for (const message of [enregistre, ...recents]) {
    if (message && estMessageConnexion(message, botId)) anciens.set(message.id, message);
  }
  for (const ancien of anciens.values()) {
    await ancien.delete().catch(journaliserErreur("démarrage : suppression de l'ancien message de connexion"));
  }

  const embed = construireEmbedConnexion(origine, commit, estNouveauCommit(configuration, commit));
  const nouveau = await salon.send({ embeds: [embed] });
  await ServerConfig.updateOne({ serverID }, { $set: { connexionMessageID: nouveau.id, connexionCommit: commit } });
  return "envoye";
}

module.exports = { TEXTE_CONNEXION, MENTION_NOUVEAU, construireEmbedConnexion, publierMessageConnexion };
