// Fil « ERROR » du salon Log : un rapport d'erreurs toutes les 5 heures, et suppression
// des rapports du bot de plus de 13 jours.
const { EmbedBuilder } = require("discord.js");
const { pause, DELAI_ENTRE_APPELS_MS } = require("./cadence");
const { enGras } = require("./typographie");
const { formaterRapport } = require("./erreurs");

const NOM_FIL = "ERROR";
const JOUR_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 13 * JOUR_MS;
const SUPPRESSION_GROUPEE_MAX_MS = 14 * JOUR_MS; // Discord ne supprime en groupe que les messages de moins de 14 jours
const AUTO_ARCHIVAGE_MINUTES = 10080; // une semaine d'inactivité avant archivage du fil

// Retrouve le fil ERROR du salon Log, qu'il soit actif ou archivé.
async function trouverFilErreurs(salonLog) {
  const actifs = await salonLog.threads.fetchActive().catch(() => null);
  const archives = await salonLog.threads.fetchArchived().catch(() => null);
  const fils = [...(actifs?.threads?.values() ?? []), ...(archives?.threads?.values() ?? [])];
  return fils.find((fil) => fil.name === NOM_FIL) ?? null;
}

// Retrouve le fil ERROR du salon Log, ou le crée s'il n'existe pas encore.
async function assurerFilErreurs(salonLog) {
  const existant = await trouverFilErreurs(salonLog);
  if (existant) return existant;

  return salonLog.threads.create({
    name: NOM_FIL,
    autoArchiveDuration: AUTO_ARCHIVAGE_MINUTES,
    reason: "Fil des erreurs du bot",
  });
}

function construireRapport(entrees) {
  return new EmbedBuilder()
    .setColor(entrees.length > 0 ? "#f04747" : "#43b581")
    .setTitle(`🛠️丨${enGras("Rapport d'erreurs")}`)
    .setDescription(formaterRapport(entrees))
    .setFooter({ text: `${entrees.length} erreur(s) sur les 5 dernières heures` })
    .setTimestamp();
}

// Supprime les rapports du bot de plus de 13 jours, en parcourant le fil page par page.
async function supprimerAnciensRapports(fil, botId, maintenant = Date.now()) {
  let avant = null;
  for (let page = 0; page < 50; page++) {
    const lot = await fil.messages.fetch(avant ? { limit: 100, before: avant } : { limit: 100 });
    const anciens = lot.filter((m) => m.author.id === botId && maintenant - m.createdTimestamp > RETENTION_MS);
    const groupes = anciens.filter((m) => maintenant - m.createdTimestamp < SUPPRESSION_GROUPEE_MAX_MS);
    const tropVieux = anciens.filter((m) => maintenant - m.createdTimestamp >= SUPPRESSION_GROUPEE_MAX_MS);

    if (groupes.size > 0) await fil.bulkDelete(groupes, true);
    for (const message of tropVieux.values()) {
      await message.delete().catch(() => {});
      await pause(DELAI_ENTRE_APPELS_MS);
    }

    if (lot.size < 100) return;
    avant = lot.last().id;
  }
}

// Publie le rapport dans le fil ERROR, puis supprime les anciens rapports.
async function publierRapportErreurs(salonLog, entrees, botId, maintenant = Date.now()) {
  const fil = await assurerFilErreurs(salonLog);
  await fil.send({ embeds: [construireRapport(entrees)] });
  await supprimerAnciensRapports(fil, botId, maintenant);
  return fil;
}

module.exports = {
  NOM_FIL,
  RETENTION_MS,
  assurerFilErreurs,
  construireRapport,
  supprimerAnciensRapports,
  publierRapportErreurs,
};
