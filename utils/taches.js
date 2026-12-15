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
const { uneConfigParServeur } = require("./configsServeur");
const { nonceEnvoi } = require("./nonceEnvoi");
const { envoyerVerifie } = require("./envoiVerifie");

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

// Envoie le rappel Daily dans le salon Daily du serveur, après avoir supprimé le précédent. Renvoie le message envoyé.
async function envoyerRappelDaily(bot, conf, precedentID, maintenant) {
  const salon = await trouverSalon(bot, conf.dailyChannelID);
  if (!salon) throw new Error(`salon Daily introuvable (${conf.dailyChannelID})`);

  if (precedentID) {
    const precedent = await salon.messages.fetch(precedentID).catch(() => null);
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
  // Nonce propre à ce rappel : une nouvelle tentative d'envoi ne publie pas un second rappel. Si l'envoi échoue alors que
  // le rappel est publié, envoyerVerifie renvoie le rappel déjà publié : il n'y a pas de second envoi.
  return envoyerVerifie(
    salon,
    { embeds: [embed], nonce: nonceEnvoi("daily", conf.serverID, maintenant), enforceNonce: true },
    { botID: bot.user.id, correspond: (message) => message.embeds?.[0]?.description === embed.data.description }
  );
}

// Rappel Daily : une fois par jour dans le salon Daily de chaque serveur. Le rappel précédent est supprimé.
// La date du dernier rappel est réservée (écriture conditionnelle) avant l'envoi : deux passages qui se chevauchent
// ne publient pas deux rappels. Un échec d'envoi annule la réservation, sauf si le rappel est en fait publié (envoyerVerifie) ;
// un échec de sauvegarde après l'envoi ne l'annule pas.
async function rappelDaily(bot, maintenant = Date.now()) {
  const configs = uneConfigParServeur(
    await ServerConfig.find({ dailyChannelID: { $nin: [null, ""] } }).sort({ _id: 1 }).lean()
  );

  for (const conf of configs) {
    const cle = `daily:${conf.serverID}`;
    if (enAttente(cle, maintenant)) continue;

    // Réservation : seulement si le dernier rappel date d'au moins 24 h, ou s'il n'y en a jamais eu.
    let avant;
    try {
      avant = await ServerConfig.findOneAndUpdate(
        {
          _id: conf._id,
          $or: [{ dailyDernierEnvoi: null }, { dailyDernierEnvoi: { $lte: new Date(maintenant - DELAI_DAILY_MS) } }],
        },
        { $set: { dailyDernierEnvoi: new Date(maintenant) } },
        { returnDocument: 'before' }
      );
    } catch (erreur) {
      console.error(`[DAILY] Réservation impossible pour le serveur ${conf.serverID} :`, erreur);
      continue;
    }
    if (!avant) continue;

    let envoye = null;
    try {
      envoye = await envoyerRappelDaily(bot, conf, avant.dailyMessageID, maintenant);
    } catch (erreur) {
      // Échec d'envoi : la réservation est annulée, et la tentative reprendra après un délai.
      await ServerConfig.updateOne(
        { _id: conf._id },
        { $set: { dailyDernierEnvoi: avant.dailyDernierEnvoi ?? null } }
      ).catch(journaliserErreur(`tâches : annulation de la réservation Daily (serveur ${conf.serverID})`));
      marquerEchec(cle, maintenant);
      console.error(`[DAILY] Rappel impossible pour le serveur ${conf.serverID} :`, erreur);
    }

    if (envoye) {
      // Le rappel est parti : une erreur d'enregistrement de son identifiant ne doit pas le faire republier.
      // updateOne et non save() : save() revalide tout le document, et un ancien document sans serverName n'est jamais enregistré.
      await ServerConfig.updateOne({ _id: conf._id }, { $set: { dailyMessageID: envoye.id } })
        .catch(journaliserErreur(`tâches : enregistrement du rappel Daily (serveur ${conf.serverID})`));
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
// `forcer` : publie sans attendre les 5 heures (utilisé quand le démarrage échoue).
async function rapportErreurs(bot, maintenant = Date.now(), forcer = false) {
  if (!forcer && maintenant - dernierRapportErreurs < DELAI_RAPPORT_ERREURS_MS) return;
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

// Lancé depuis l'événement ready : un second appel ne crée pas un second jeu de minuteries.
// Le premier passage a lieu une minute après le démarrage.
let minuterie = null;
function demarrerTaches(bot) {
  if (minuterie) return minuterie;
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
  minuterie = setInterval(passage, PERIODE_PASSAGE_MS);
  setInterval(passageTicketsVides, PERIODE_TICKETS_VIDES_MS);
  return minuterie;
}

// Publie le rapport d'erreurs tout de suite, dans le fil ERROR de chaque serveur configuré (au démarrage, en cas d'échec).
function publierRapportErreursMaintenant(bot) {
  return rapportErreurs(bot, Date.now(), true);
}

module.exports = { demarrerTaches, rappelDaily, faitSaviezVous, rapportErreurs, publierRapportErreursMaintenant };
