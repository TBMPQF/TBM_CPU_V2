// Tâches automatiques, lancées une fois au démarrage du bot :
// rappel Daily (24 h), « le saviez-vous » (24 h), rapport d'erreurs (5 h) avec suppression
// des messages de plus de 13 jours, et fermeture des tickets inactifs (1 h).
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const messagesRandom = require("../models/messageRandom");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");
const { enGras } = require("./typographie");
const { viderErreurs, formaterRapport } = require("./erreurs");
const { controlerTicketsInactifs } = require("./tickets");

const HEURE_MS = 60 * 60 * 1000;
const PERIODE_PASSAGE_MS = 10 * 60 * 1000; // le planificateur se réveille toutes les 10 minutes
const DELAI_DAILY_MS = 24 * HEURE_MS;
const DELAI_SAVIEZ_VOUS_MS = 24 * HEURE_MS;
const DELAI_RAPPORT_ERREURS_MS = 5 * HEURE_MS;
const DELAI_CONTROLE_TICKETS_MS = HEURE_MS;
const RETENTION_ERREURS_MS = 13 * 24 * HEURE_MS; // Discord ne supprime en groupe que les messages de moins de 14 jours
const DELAI_NOUVEL_ESSAI_MS = HEURE_MS; // après un échec, on attend une heure avant de réessayer

const echecs = new Map(); // clé -> date à partir de laquelle on peut réessayer
let dernierRapportErreurs = Date.now();
let dernierControleTickets = Date.now();

const enAttente = (cle, maintenant) => (echecs.get(cle) ?? 0) > maintenant;
const marquerEchec = (cle, maintenant) => echecs.set(cle, maintenant + DELAI_NOUVEL_ESSAI_MS);
const unAuHasard = (liste) => liste[Math.floor(Math.random() * liste.length)];
const iconeServeur = (guild) => guild.iconURL() ?? undefined;

async function trouverSalon(bot, id) {
  return bot.channels.cache.get(id) ?? bot.channels.fetch(id).catch(() => null);
}

// Rappel Daily : une fois par jour dans le salon Daily de chaque serveur. Le rappel précédent est supprimé.
async function rappelDaily(bot, maintenant = Date.now()) {
  const configs = await ServerConfig.find({ dailyChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    const cle = `daily:${conf.serverID}`;
    if (conf.dailyDernierEnvoi && maintenant - conf.dailyDernierEnvoi.getTime() < DELAI_DAILY_MS) continue;
    if (enAttente(cle, maintenant)) continue;

    try {
      const salon = await trouverSalon(bot, conf.dailyChannelID);
      if (!salon) throw new Error(`salon Daily introuvable (${conf.dailyChannelID})`);

      if (conf.dailyMessageID) {
        const precedent = await salon.messages.fetch(conf.dailyMessageID).catch(() => null);
        if (precedent) await precedent.delete().catch(() => {});
      }

      const embed = new EmbedBuilder()
        .setDescription("@here. 𝐍'oubliez pas de récupérer votre `𝐃aily` ! ")
        .setColor("Red")
        .setFooter({
          text: `${enGras("Cordialement, l'équipe")} ${salon.guild.name}`,
          iconURL: iconeServeur(salon.guild),
        })
        .setTimestamp();
      const envoye = await salon.send({ embeds: [embed] });

      conf.dailyMessageID = envoye.id;
      conf.dailyDernierEnvoi = new Date(maintenant);
      await conf.save();
    } catch (erreur) {
      marquerEchec(cle, maintenant);
      console.error(`[DAILY] Rappel impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// « Le saviez-vous » : un fait par jour dans le salon choisi avec /saviezvous.
async function faitSaviezVous(bot, maintenant = Date.now()) {
  const configs = await ServerConfig.find({ saviezVousChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    const cle = `saviez:${conf.serverID}`;
    if (conf.saviezVousDernierEnvoi && maintenant - conf.saviezVousDernierEnvoi.getTime() < DELAI_SAVIEZ_VOUS_MS) continue;
    if (enAttente(cle, maintenant)) continue;

    try {
      const salon = await trouverSalon(bot, conf.saviezVousChannelID);
      if (!salon) throw new Error(`salon introuvable (${conf.saviezVousChannelID})`);

      const embed = new EmbedBuilder()
        .setColor("#b3c7ff")
        .setTitle(`💡丨${enGras("Le saviez-vous ?")}`)
        .setDescription(enGras(unAuHasard(messagesRandom.saviezVous)))
        .setFooter({
          text: `${enGras("Cordialement, l'équipe")} ${salon.guild.name}`,
          iconURL: iconeServeur(salon.guild),
        });
      await salon.send({ embeds: [embed] });

      conf.saviezVousDernierEnvoi = new Date(maintenant);
      await conf.save();
    } catch (erreur) {
      marquerEchec(cle, maintenant);
      console.error(`[SAVIEZ-VOUS] Envoi impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// Rapport d'erreurs toutes les 5 heures, puis suppression des messages de plus de 13 jours dans le salon.
async function rapportErreurs(bot, maintenant = Date.now()) {
  if (maintenant - dernierRapportErreurs < DELAI_RAPPORT_ERREURS_MS) return;
  dernierRapportErreurs = maintenant;

  const entrees = viderErreurs();
  const configs = await ServerConfig.find({ erreursChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    try {
      const salon = await trouverSalon(bot, conf.erreursChannelID);
      if (!salon) throw new Error(`salon introuvable (${conf.erreursChannelID})`);

      const embed = new EmbedBuilder()
        .setColor(entrees.length > 0 ? "#f04747" : "#43b581")
        .setTitle(`🛠️丨${enGras("Rapport d'erreurs")}`)
        .setDescription(formaterRapport(entrees))
        .setFooter({ text: `${entrees.length} erreur(s) sur les 5 dernières heures` })
        .setTimestamp();
      await salon.send({ embeds: [embed] });

      await supprimerAnciensMessages(salon, maintenant);
    } catch (erreur) {
      console.error(`[ERREURS] Rapport impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

async function supprimerAnciensMessages(salon, maintenant) {
  const messages = await salon.messages.fetch({ limit: 100 });
  const anciens = messages.filter((message) => maintenant - message.createdTimestamp > RETENTION_ERREURS_MS);
  if (anciens.size > 0) await salon.bulkDelete(anciens, true);
}

async function controleTickets(bot, maintenant = Date.now()) {
  if (maintenant - dernierControleTickets < DELAI_CONTROLE_TICKETS_MS) return;
  dernierControleTickets = maintenant;
  await controlerTicketsInactifs(bot, maintenant);
}

// Lancé une seule fois, depuis l'événement ready. Le premier passage a lieu une minute après le démarrage.
function demarrerTaches(bot) {
  const passage = async () => {
    const maintenant = Date.now();
    const taches = [
      ["rappel Daily", rappelDaily],
      ["le saviez-vous", faitSaviezVous],
      ["rapport d'erreurs", rapportErreurs],
      ["tickets inactifs", controleTickets],
    ];

    for (const [nom, tache] of taches) {
      try {
        await tache(bot, maintenant);
      } catch (erreur) {
        console.error(`[TACHES] ${nom} :`, erreur);
      }
    }
  };

  setTimeout(passage, 60 * 1000);
  setInterval(passage, PERIODE_PASSAGE_MS);
}

module.exports = { demarrerTaches, rappelDaily, faitSaviezVous, rapportErreurs };
