// Tâches automatiques, lancées au démarrage du bot :
// rappel Daily (24 h), « le saviez-vous » (24 h), rapport d'erreurs dans le fil ERROR (5 h) et tickets inactifs (1 h).
// Le planificateur passe toutes les 10 minutes ; les tickets vides (sans message de l'auteur) sont contrôlés toutes les 2 minutes.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");
const { enGras } = require("./typographie");
const { viderErreurs, journaliserErreur } = require("./erreurs");
const { nettoyerRapportsErreurs, publierRapportErreurs } = require("./filErreurs");
const { envoyerSaviezVous, enregistrerDernierSaviezVous } = require("./saviezVous");
const { controlerTicketsInactifs, controlerTicketsVides } = require("./tickets");
const { expirerEffetsBoutique } = require("./boutique");
const { journalActif } = require("./journal");

const HEURE_MS = 60 * 60 * 1000;
const PERIODE_PASSAGE_MS = 10 * 60 * 1000; // le planificateur se réveille toutes les 10 minutes
const PERIODE_TICKETS_VIDES_MS = 2 * 60 * 1000; // délais de 10 et 15 min des tickets vides : contrôle toutes les 2 minutes
const DELAI_DAILY_MS = 24 * HEURE_MS;
const DELAI_SAVIEZ_VOUS_MS = 24 * HEURE_MS;
const DELAI_RAPPORT_ERREURS_MS = 5 * HEURE_MS;
const DELAI_CONTROLE_TICKETS_MS = HEURE_MS;
const DELAI_NOUVEL_ESSAI_MS = HEURE_MS; // après un échec, on attend une heure avant de réessayer

const echecs = new Map(); // clé -> date à partir de laquelle on peut réessayer
let dernierRapportErreurs = Date.now();
let dernierControleTickets = Date.now();

const enAttente = (cle, maintenant) => (echecs.get(cle) ?? 0) > maintenant;
const marquerEchec = (cle, maintenant) => echecs.set(cle, maintenant + DELAI_NOUVEL_ESSAI_MS);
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
        if (precedent) await precedent.delete().catch(journaliserErreur("tâches : suppression de l'ancien message du jour"));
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

      // updateOne et non save() : save() revalide tout le document, et un ancien document sans serverName n'est jamais enregistré.
      await ServerConfig.updateOne(
        { serverID: conf.serverID },
        { $set: { dailyMessageID: envoye.id, dailyDernierEnvoi: new Date(maintenant) } }
      );
    } catch (erreur) {
      marquerEchec(cle, maintenant);
      console.error(`[DAILY] Rappel impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// « Le saviez-vous » : un fait par jour dans le salon choisi depuis /setconfig.
async function faitSaviezVous(bot, maintenant = Date.now()) {
  const configs = await ServerConfig.find({ saviezVousChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    const cle = `saviez:${conf.serverID}`;
    if (conf.saviezVousDernierEnvoi && maintenant - conf.saviezVousDernierEnvoi.getTime() < DELAI_SAVIEZ_VOUS_MS) continue;
    if (enAttente(cle, maintenant)) continue;

    try {
      const salon = await trouverSalon(bot, conf.saviezVousChannelID);
      if (!salon) throw new Error(`salon introuvable (${conf.saviezVousChannelID})`);

      const envoye = await envoyerSaviezVous(salon, conf.saviezVousMessageID, conf.saviezVousMessageChannelID);
      await enregistrerDernierSaviezVous(conf.serverID, envoye, new Date(maintenant));
    } catch (erreur) {
      marquerEchec(cle, maintenant);
      console.error(`[SAVIEZ-VOUS] Envoi impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// Rapport d'erreurs toutes les 5 heures, dans le fil ERROR du salon Log de chaque serveur configuré.
async function rapportErreurs(bot, maintenant = Date.now()) {
  if (maintenant - dernierRapportErreurs < DELAI_RAPPORT_ERREURS_MS) return;
  dernierRapportErreurs = maintenant;

  // Les erreurs sont vidées une seule fois : chaque serveur reçoit le même rapport.
  const entrees = viderErreurs();
  const configs = await ServerConfig.find({ logChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    if (!journalActif(conf, "erreurs")) continue; // rapport coupé dans /setconfig
    try {
      const salonLog = await trouverSalon(bot, conf.logChannelID);
      if (!salonLog) throw new Error(`salon Log introuvable (${conf.logChannelID})`);

      await publierRapportErreurs(salonLog, entrees, bot.user.id, maintenant);
    } catch (erreur) {
      console.error(`[ERREURS] Rapport impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
}

// Au démarrage, le fil ERROR de chaque serveur ne garde que son dernier rapport : les autres sont supprimés.
async function nettoyerFilsErreurs(bot, maintenant = Date.now()) {
  const configs = await ServerConfig.find({ logChannelID: { $nin: [null, ""] } });

  for (const conf of configs) {
    try {
      const salonLog = await trouverSalon(bot, conf.logChannelID);
      if (!salonLog) throw new Error(`salon Log introuvable (${conf.logChannelID})`);

      await nettoyerRapportsErreurs(salonLog, bot.user.id, maintenant);
    } catch (erreur) {
      console.error(`[ERREURS] Nettoyage impossible pour le serveur ${conf.serverID} :`, erreur);
    }
    await pause(DELAI_ENTRE_APPELS_MS);
  }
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
      ["boutique (expirations)", expirerEffetsBoutique],
    ];

    for (const [nom, tache] of taches) {
      try {
        await tache(bot, maintenant);
      } catch (erreur) {
        console.error(`[TACHES] ${nom} :`, erreur);
      }
    }
  };

  // Les délais de 10 et 15 minutes des tickets vides demandent un contrôle plus fréquent.
  // Un seul contrôle à la fois : si le précédent n'est pas fini, on attend le suivant.
  let controleTicketsVidesEnCours = false;
  const passageTicketsVides = async () => {
    if (controleTicketsVidesEnCours) return;
    controleTicketsVidesEnCours = true;
    try {
      await controlerTicketsVides(bot, Date.now());
    } catch (erreur) {
      console.error("[TACHES] tickets vides :", erreur);
    } finally {
      controleTicketsVidesEnCours = false;
    }
  };

  setTimeout(passage, 60 * 1000);
  setTimeout(() => {
    nettoyerFilsErreurs(bot).catch((erreur) => console.error("[ERREURS] Nettoyage du fil impossible :", erreur));
  }, 60 * 1000);
  setInterval(passage, PERIODE_PASSAGE_MS);
  setInterval(passageTicketsVides, PERIODE_TICKETS_VIDES_MS);
}

module.exports = { demarrerTaches, rappelDaily, faitSaviezVous, rapportErreurs };
