// Récapitulatif hebdomadaire : le dimanche à partir de 19 h (heure de Paris), le salon des annonces de chaque serveur
// reçoit le bilan de la semaine (messages, vocal, XP), puis les compteurs repartent de zéro.
// Une seule publication par serveur et par semaine : la semaine est réservée dans ServerConfig.dernierRecap avant l'envoi,
// par une écriture conditionnelle sur le document. Si l'envoi échoue, la réservation est annulée et la prochaine vérification
// réessaie, sauf si le bilan est déjà dans le salon (envoyerVerifie). Si un serveur a deux documents ServerConfig,
// seul le plus ancien sert : il n'est publié qu'une fois.
const { EmbedBuilder } = require("discord.js");
const ServerConfig = require("../models/serverConfig");
const User = require("../models/experience");
const { journaliserErreur } = require("./erreurs");
const { uneConfigParServeur } = require("./configsServeur");
const { nonceEnvoi } = require("./nonceEnvoi");
const { envoyerVerifie } = require("./envoiVerifie");
const { formaterVocal } = require("./journalBoutique");

const FUSEAU = "Europe/Paris";
const HEURE_RECAP = 19;
const INTERVALLE_VERIFICATION_MS = 10 * 60 * 1000;
const TOP = 3;
const MEDAILLES = ["🥇", "🥈", "🥉"];

const formateurParis = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSEAU,
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hour12: false,
});

// Jour de la semaine, date (AAAA-MM-JJ) et heure, à Paris.
function partiesParis(date) {
  const p = Object.fromEntries(formateurParis.formatToParts(date).map((x) => [x.type, x.value]));
  return { jourSemaine: p.weekday, cle: `${p.year}-${p.month}-${p.day}`, heure: Number(p.hour) % 24 };
}

// Date (AAAA-MM-JJ) du dimanche de la publication, si la date donnée est dans le créneau (dimanche, à partir de 19 h).
function cleRecapPour(date) {
  const { jourSemaine, cle, heure } = partiesParis(date);
  return jourSemaine === "Sun" && heure >= HEURE_RECAP ? cle : null;
}

// Bilan à partir des compteurs de chaque membre : totaux et trois meilleurs par catégorie (les zéros sont exclus).
function calculerBilan(membres) {
  const total = (champ) => membres.reduce((somme, m) => somme + (Number(m[champ]) || 0), 0);
  const classement = (champ) => membres
    .filter((m) => (Number(m[champ]) || 0) > 0)
    .sort((a, b) => b[champ] - a[champ])
    .slice(0, TOP)
    .map((m) => ({ userID: m.userID, valeur: m[champ] }));
  return {
    participants: membres.length,
    messages: total("semaineMessages"),
    xp: total("semaineXP"),
    vocal: total("semaineVocal"),
    topMessages: classement("semaineMessages"),
    topXP: classement("semaineXP"),
    topVocal: classement("semaineVocal"),
  };
}

function texteTop(classement, formater) {
  if (!classement.length) return "Aucune activité cette semaine.";
  return classement.map((t, i) => `${MEDAILLES[i]} <@${t.userID}> · ${formater(t.valeur)}`).join("\n");
}

function construireEmbedRecap(bilan, cle) {
  const nombre = (valeur) => valeur.toLocaleString("fr-FR");
  const date = new Date(`${cle}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: FUSEAU });
  return new EmbedBuilder()
    .setColor("Gold")
    .setTitle("📊 Récap de la semaine")
    .setDescription(`Bilan du dimanche ${date} · ${bilan.participants} membre(s) actif(s)`)
    .addFields(
      { name: `💬 Messages · ${nombre(bilan.messages)}`, value: texteTop(bilan.topMessages, nombre) },
      { name: `🎙️ Vocal · ${formaterVocal(bilan.vocal)}`, value: texteTop(bilan.topVocal, formaterVocal) },
      { name: `✨ XP gagnée · ${nombre(bilan.xp)}`, value: texteTop(bilan.topXP, nombre) },
    )
    .setFooter({ text: "Les compteurs repartent de zéro pour la semaine qui commence." })
    .setTimestamp();
}

async function bilanDuServeur(serverID) {
  const membres = await User.find({
    serverID,
    $or: [{ semaineMessages: { $gt: 0 } }, { semaineXP: { $gt: 0 } }, { semaineVocal: { $gt: 0 } }],
  }).select("userID semaineMessages semaineXP semaineVocal").lean();
  return calculerBilan(membres);
}

// Réserve la semaine, publie le bilan, puis remet les compteurs à zéro. Renvoie false si la semaine est déjà prise.
async function publierRecapServeur(bot, config, cle) {
  const avant = await ServerConfig.findOneAndUpdate(
    { _id: config._id, dernierRecap: { $ne: cle } },
    { $set: { dernierRecap: cle } },
    { returnDocument: 'before' }
  );
  if (!avant) return false;

  try {
    const salon = bot.guilds.cache.get(config.serverID)?.channels.cache.get(config.AnnoucementChannelID);
    if (!salon) throw new Error("salon des annonces introuvable");
    const bilan = await bilanDuServeur(config.serverID);
    const embed = construireEmbedRecap(bilan, cle);
    // Nonce propre à la semaine : une nouvelle tentative d'envoi ne publie pas le bilan une seconde fois. Si l'envoi échoue
    // alors que le bilan est publié, envoyerVerifie le retrouve dans le salon : la semaine reste réservée.
    await envoyerVerifie(
      salon,
      { embeds: [embed], nonce: nonceEnvoi("recap", config.serverID, cle), enforceNonce: true },
      { botID: bot.user.id, correspond: (message) => message.embeds?.[0]?.title === embed.data.title }
    );
  } catch (erreur) {
    // Échec, et bilan absent du salon : la semaine est rendue et la prochaine vérification réessaie.
    await ServerConfig.updateOne(
      { _id: config._id, dernierRecap: cle },
      { $set: { dernierRecap: avant.dernierRecap ?? null } }
    );
    throw erreur;
  }

  // Le bilan est publié : une erreur ici ne doit pas le faire publier une seconde fois, elle est seulement journalisée.
  await User.updateMany(
    { serverID: config.serverID },
    { $set: { semaineMessages: 0, semaineXP: 0, semaineVocal: 0 } }
  ).catch(journaliserErreur(`recap hebdo : remise à zéro (serveur ${config.serverID})`));
  return true;
}

// Une vérification : hors du créneau, ne fait rien. Dans le créneau, publie pour chaque serveur configuré.
async function verifierRecaps(bot, date = new Date()) {
  const cle = cleRecapPour(date);
  if (!cle) return [];
  const configs = uneConfigParServeur(await ServerConfig.find({ AnnoucementChannelID: { $ne: null } }).sort({ _id: 1 }).lean());
  const resultats = [];
  for (const config of configs) {
    resultats.push(await publierRecapServeur(bot, config, cle).catch(journaliserErreur(`recap hebdo : serveur ${config.serverID}`)));
  }
  return resultats;
}

let minuterie = null;

// Lancé une fois par ready.js : un second appel ne crée pas un second minuteur.
function demarrerRecapHebdo({ bot }) {
  if (minuterie) return minuterie;
  minuterie = setInterval(() => {
    verifierRecaps(bot).catch(journaliserErreur("recap hebdo : vérification"));
  }, INTERVALLE_VERIFICATION_MS);
  return minuterie;
}

module.exports = {
  partiesParis,
  cleRecapPour,
  calculerBilan,
  construireEmbedRecap,
  publierRecapServeur,
  verifierRecaps,
  demarrerRecapHebdo,
  INTERVALLE_VERIFICATION_MS,
};
