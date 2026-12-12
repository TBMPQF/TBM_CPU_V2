"use strict";
// Message « Je viens tout juste de me connecter » du salon des logs. Il est édité à chaque démarrage, jamais reposté :
// le salon ne se remplit pas. Son identifiant est gardé dans la configuration du serveur (connexionMessageID), ce qui permet
// de le retrouver même au-delà des 100 derniers messages du salon.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { journalActif } = require("./journal");

const TEXTE_CONNEXION = "**Je viens tout juste de me connecter. :warning:**";

function construireEmbedConnexion(origine, commit) {
  return new EmbedBuilder()
    .setDescription(TEXTE_CONNEXION)
    .setColor("White")
    .setFooter({ text: `丨${origine} · Commit ${commit}` })
    .setTimestamp();
}

function estMessageConnexion(message, botId) {
  return message?.author?.id === botId && message.embeds?.[0]?.description === TEXTE_CONNEXION;
}

async function enregistrerIdentifiant(serverID, id) {
  await ServerConfig.updateOne({ serverID }, { connexionMessageID: id });
}

// Édite le message de connexion du salon, ou envoie un nouveau message si aucun ne peut être modifié.
// Renvoie « desactive », « edite » ou « envoye ».
async function publierMessageConnexion({ salon, serverID, botId, configuration, origine, commit }) {
  if (!journalActif(configuration, "connexion")) return "desactive";

  const embed = construireEmbedConnexion(origine, commit);

  // Le message enregistré est cherché directement : il peut être plus ancien que les 100 derniers messages du salon.
  const enregistre = configuration?.connexionMessageID
    ? await salon.messages.fetch(configuration.connexionMessageID).catch(() => null)
    : null;
  const recents = await salon.messages.fetch({ limit: 100 }).then((lot) => [...lot.values()]).catch(() => []);
  const connexions = recents.filter((message) => estMessageConnexion(message, botId));

  // Le message enregistré est gardé ; sinon le plus récent message de connexion (Discord renvoie du plus récent au plus ancien).
  const cible = (enregistre && estMessageConnexion(enregistre, botId) ? enregistre : connexions[0]) ?? null;

  if (cible) {
    // Les autres messages de connexion sont d'anciens doublons : il n'en reste qu'un dans le salon.
    for (const doublon of connexions) {
      if (doublon.id !== cible.id) await doublon.delete().catch(() => null);
    }
    try {
      await cible.edit({ embeds: [embed] });
      if (cible.id !== configuration?.connexionMessageID) await enregistrerIdentifiant(serverID, cible.id);
      return "edite";
    } catch {
      // Le message ne peut plus être modifié (supprimé à la main, permissions) : un nouveau est envoyé ci-dessous.
    }
  }

  const nouveau = await salon.send({ embeds: [embed] });
  await enregistrerIdentifiant(serverID, nouveau.id);
  return "envoye";
}

module.exports = { TEXTE_CONNEXION, construireEmbedConnexion, publierMessageConnexion };
