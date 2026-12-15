"use strict";
// Anniversaires : lecture de la date JJ/MM, date du jour à Paris, message du jour dans le salon des annonces.
const Anniversaire = require("../models/anniversaire");
const ServerConfig = require("../models/serverConfig");
const { enGras } = require("./typographie");

const DATE_SAISIE = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/;
const JOURS_PAR_MOIS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // février accepte le 29 : anniversaire possible
const FORMAT_PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
const LIMITE_SERVEURS = 50;

// Date saisie « JJ/MM » (par exemple 12/03 ou 1/3) : null si elle n'existe pas.
function lireDateAnniversaire(texte) {
  const correspondance = DATE_SAISIE.exec(String(texte ?? ""));
  if (!correspondance) return null;
  const jour = Number(correspondance[1]);
  const mois = Number(correspondance[2]);
  if (mois < 1 || mois > 12) return null;
  if (jour < 1 || jour > JOURS_PAR_MOIS[mois - 1]) return null;
  return { jour, mois };
}

const estBissextile = (annee) => (annee % 4 === 0 && annee % 100 !== 0) || annee % 400 === 0;

// Le jour courant à Paris : clé AAAA-MM-JJ et ses composantes.
function dateDuJour(maintenant = Date.now()) {
  const cle = FORMAT_PARIS.format(new Date(maintenant));
  return { cle, annee: Number(cle.slice(0, 4)), mois: Number(cle.slice(5, 7)), jour: Number(cle.slice(8, 10)) };
}

// Les dates qui se fêtent ce jour-là. Le 29 février est fêté le 1er mars les années sans 29 février.
function ciblesDuJour({ jour, mois, annee }) {
  const cibles = [{ jour, mois }];
  if (jour === 1 && mois === 3 && !estBissextile(annee)) cibles.push({ jour: 29, mois: 2 });
  return cibles;
}

async function trouverSalon(bot, identifiant) {
  return bot.channels.cache.get(identifiant) ?? bot.channels.fetch(identifiant).catch(() => null);
}

// Publie, une fois par jour et par anniversaire, le message des membres qui fêtent leur anniversaire aujourd'hui.
// Un membre qui a quitté le serveur n'est pas fêté. La réclamation est atomique : un second passage ne refête pas.
async function annoncerAnniversaires(bot, maintenant = Date.now()) {
  const configs = await ServerConfig.find({ AnnoucementChannelID: { $nin: [null, ""] } }).limit(LIMITE_SERVEURS);
  const jour = dateDuJour(maintenant);

  for (const config of configs) {
    try {
      await annoncerDuServeur(bot, config, jour);
    } catch (erreur) {
      // Un serveur en erreur (salon supprimé, droits retirés) n'empêche pas les autres d'être traités.
      console.error(`[ANNIVERSAIRES] Serveur ${config.serverID} :`, erreur);
    }
  }
}

async function annoncerDuServeur(bot, config, jour) {
  const guilde = bot.guilds.cache.get(config.serverID);
  const salon = guilde ? await trouverSalon(bot, config.AnnoucementChannelID) : null;
  if (!guilde || !salon) return;

  const candidats = await Anniversaire.find({
    guildId: config.serverID,
    derniereAnnonce: { $ne: jour.cle },
    $or: ciblesDuJour(jour),
  });

  const reclames = [];
  for (const candidat of candidats) {
    const membre = await guilde.members.fetch(candidat.userId).catch(() => null);
    if (!membre) continue;
    const reclame = await Anniversaire.findOneAndUpdate(
      { _id: candidat._id, derniereAnnonce: { $ne: jour.cle } },
      { $set: { derniereAnnonce: jour.cle } },
      { returnDocument: 'after' }
    );
    if (reclame) reclames.push(reclame);
  }
  if (!reclames.length) return;

  try {
    await salon.send({
      content: `🎂丨${enGras("Joyeux anniversaire")} ${reclames.map((r) => `<@${r.userId}>`).join(", ")} ! 🥳`,
      allowedMentions: { users: reclames.map((r) => r.userId) },
    });
  } catch (erreur) {
    // Envoi raté (erreur Discord passagère, par exemple) : la réclamation est libérée pour que le prochain passage réessaie.
    await Anniversaire.updateMany({ _id: { $in: reclames.map((r) => r._id) } }, { $set: { derniereAnnonce: null } });
    throw erreur;
  }
}

module.exports = { lireDateAnniversaire, dateDuJour, ciblesDuJour, estBissextile, annoncerAnniversaires };
