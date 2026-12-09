// Suivi du temps et de l'XP en vocal.
//
// Règle : un membre est suivi si, et seulement si, il est dans un salon vocal (pas le salon AFK), qu'il n'est
// ni muet ni sourd, et que son salon compte au moins MIN_ACTIVE_HUMANS humains actifs. Seul, on ne compte rien.
// Chaque événement vocal passe par reconcilierSalon, qui applique la règle au salon concerné : le premier arrivé
// est suivi dès qu'un second le rejoint, et le membre qui part en duo a son temps compté jusqu'à son départ.
//
// Le temps est crédité par passages de 7 minutes et à chaque départ. Chaque crédit écrit aussi, dans la même
// opération, l'instant jusqu'auquel le temps est compté (vocalCreditedAt). Au démarrage, restaurerSuiviVocal
// reprend le suivi depuis cet instant, au plus RATTRAPAGE_MAX_MS en arrière : un redémarrage ne fait plus perdre de temps.

const { ChannelType } = require("discord.js");
const moment = require("moment-timezone");
const User = require("../models/experience");
const InVocal = require("../models/inVocal");
const levelUp = require("../models/levelUp");
const { ajouterXp, ajouterTempsVocal } = require("../utils/experience");

const MIN_ACTIVE_HUMANS = 2;
const INTERVALLE_XP_MS = 7 * 60 * 1000;   // temps et XP comptés toutes les 7 minutes
const RATTRAPAGE_MAX_MS = 10 * 60 * 1000; // au redémarrage, pas plus de 10 minutes rattrapées

const voiceUsers = new Map(); // userId -> { joinTimestamp, serverId, channelId } : membres suivis
const unmuteRequests = new Map();
let xpDistributionInterval = null;

// Les événements vocaux et la reprise au démarrage passent les uns après les autres.
let fileVocal = Promise.resolve();
function enFile(tache) {
  const resultat = fileVocal.then(tache);
  fileVocal = resultat.catch(() => {});
  return resultat;
}

function isAfkChannel(guild, channelId) {
  return Boolean(guild?.afkChannelId && guild.afkChannelId === channelId);
}

function isEligibleChannel(guild, channel) {
  if (!channel || isAfkChannel(guild, channel.id)) return false;
  return channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice;
}

function isHumanAfk(voiceState) {
  if (!voiceState) return true;
  return Boolean(voiceState.selfMute || voiceState.selfDeaf || voiceState.serverMute || voiceState.serverDeaf);
}

function countHumans(channel) {
  if (!channel) return 0;
  return channel.members.filter((m) => !m.user.bot).size;
}

function countActiveHumans(channel) {
  if (!channel) return 0;
  return channel.members.filter((m) => !m.user.bot && m.voice && !isHumanAfk(m.voice)).size;
}

async function upsertInVocal(member, channel) {
  await InVocal.updateOne(
    { discordId: member.id, serverId: member.guild.id },
    {
      $set: { username: member.user.tag, vocalName: channel?.name || "Unknown" },
      $setOnInsert: { joinTimestamp: moment().tz("Europe/Paris").toDate() },
    },
    { upsert: true }
  );
}

// Compte le temps écoulé depuis le dernier crédit et repart de maintenant. Synchrone : deux crédits
// d'un même membre ne peuvent pas se chevaucher.
function prendreTemps(userId) {
  const suivi = voiceUsers.get(userId);
  if (!suivi) return null;
  const now = Date.now();
  const secondes = Math.max(0, Math.round((now - suivi.joinTimestamp) / 1000));
  suivi.joinTimestamp = now;
  return { serverId: suivi.serverId, secondes, now };
}

// Ouvre le suivi : le temps compte à partir de maintenant.
async function ouvrirSuivi(member, channel) {
  const maintenant = Date.now();
  voiceUsers.set(member.id, { joinTimestamp: maintenant, serverId: member.guild.id, channelId: channel.id });
  await Promise.all([
    upsertInVocal(member, channel).catch(() => {}),
    User.updateOne({ userID: member.id, serverID: member.guild.id }, { $set: { vocalCreditedAt: new Date(maintenant) } }).catch(() => {}),
  ]);
}

// Ferme le suivi : le temps écoulé est compté jusqu'à maintenant, puis le membre est retiré.
async function fermerSuivi(userId) {
  const temps = prendreTemps(userId);
  voiceUsers.delete(userId);
  if (!temps) return;
  await updateUserVoiceTime(userId, temps.serverId, temps.secondes, new Date(temps.now));
  await InVocal.deleteOne({ discordId: userId, serverId: temps.serverId }).catch(() => {});
}

// Applique la règle au salon : les membres actifs sont suivis si le salon compte assez d'humains actifs,
// sinon les membres suivis dans ce salon sont arrêtés.
async function reconcilierSalon(guild, channel) {
  const actif = isEligibleChannel(guild, channel) && countActiveHumans(channel) >= MIN_ACTIVE_HUMANS;
  const attendus = new Map();
  if (actif) {
    for (const [, m] of channel.members) {
      if (!m.user.bot && !isHumanAfk(m.voice)) attendus.set(m.id, m);
    }
  }
  for (const [userId, suivi] of [...voiceUsers]) {
    if (suivi.channelId === channel.id && !attendus.has(userId)) await fermerSuivi(userId);
  }
  for (const [, m] of attendus) {
    if (!voiceUsers.has(m.id)) await ouvrirSuivi(m, channel);
  }
}

// Point d'entrée de voiceStateUpdate : le membre passe de oldChan à newChan (null = hors vocal).
function traiterVocal(guild, member, oldChan, newChan) {
  return enFile(async () => {
    const suivi = voiceUsers.get(member.id);
    if (suivi && suivi.channelId !== newChan?.id) await fermerSuivi(member.id);

    const salons = new Map();
    if (oldChan) salons.set(oldChan.id, oldChan);
    if (newChan) salons.set(newChan.id, newChan);
    for (const salon of salons.values()) await reconcilierSalon(guild, salon);

    // Renommage du salon : la fiche "vocal" des membres suivis garde le bon nom.
    if (oldChan && newChan && oldChan.id === newChan.id && oldChan.name !== newChan.name) {
      for (const [, m] of newChan.members) {
        if (voiceUsers.has(m.id)) await upsertInVocal(m, newChan).catch(() => {});
      }
    }
  });
}

// Démarrage : reprend le suivi des membres déjà en vocal, avec les mêmes règles qu'en direct. Le temps repart
// du dernier crédit enregistré, au plus RATTRAPAGE_MAX_MS en arrière. Renvoie le plus ancien de ces crédits,
// pour aligner le premier passage d'XP (voir initializeXpDistributionInterval).
function restaurerSuiviVocal(bot) {
  return enFile(async () => {
    const maintenant = Date.now();
    let ancrage = null;
    for (const [, guild] of bot.guilds.cache) {
      const presents = [];
      for (const [, channel] of guild.channels.cache) {
        if (!isEligibleChannel(guild, channel) || countActiveHumans(channel) < MIN_ACTIVE_HUMANS) continue;
        for (const [, member] of channel.members) {
          if (member.user.bot || isHumanAfk(member.voice)) continue;
          const doc = await User.findOne({ userID: member.id, serverID: guild.id }).catch(() => null);
          const dernier = doc?.vocalCreditedAt ? Math.min(new Date(doc.vocalCreditedAt).getTime(), maintenant) : null;
          const depuis = dernier === null ? maintenant : Math.max(dernier, maintenant - RATTRAPAGE_MAX_MS);
          voiceUsers.set(member.id, { joinTimestamp: depuis, serverId: guild.id, channelId: channel.id });
          if (dernier !== null && (ancrage === null || dernier < ancrage)) ancrage = dernier;
          presents.push(member.id);
          await upsertInVocal(member, channel).catch(() => {});
        }
      }
      // Fiches "vocal" de membres partis pendant l'arrêt : on les retire.
      await InVocal.deleteMany({ serverId: guild.id, discordId: { $nin: presents } }).catch(() => {});
    }
    return ancrage;
  });
}

// Passage périodique : temps compté pour chaque membre suivi, puis XP (pas d'XP si le salon n'a qu'un humain).
function initializeXpDistributionInterval(bot, ancrage = null) {
  if (xpDistributionInterval) return;
  const passage = () => updateVoiceTimeForAllUsers(bot).catch((erreur) => console.error("[VOCAL XP] Erreur du passage périodique :", erreur));
  const maintenant = Date.now();
  // Après un redémarrage rapide, le premier passage tombe à l'ancrage + 7 min : le rythme d'avant l'arrêt est gardé.
  const premier = ancrage === null ? maintenant + INTERVALLE_XP_MS : Math.max(maintenant, ancrage + INTERVALLE_XP_MS);
  xpDistributionInterval = setTimeout(async () => {
    xpDistributionInterval = setInterval(passage, INTERVALLE_XP_MS);
    await passage();
  }, premier - maintenant);
}

async function updateVoiceTimeForAllUsers(bot) {
  for (const userId of [...voiceUsers.keys()]) {
    const suivi = voiceUsers.get(userId);
    if (!suivi) continue;

    const temps = prendreTemps(userId);
    if (!temps) continue;
    await updateUserVoiceTime(userId, temps.serverId, temps.secondes, new Date(temps.now));
    if (!voiceUsers.has(userId)) continue; // fermé pendant l'écriture

    const guild = bot.guilds.cache.get(suivi.serverId);
    const member = guild?.members.cache.get(userId);
    const channel = member?.voice?.channel;
    if (!channel || isAfkChannel(guild, channel.id)) continue;
    if (countHumans(channel) <= 1) continue; // pas d'XP seul

    await addExperience(member, suivi.serverId, tirerXpVocal(member));
  }
}

// XP d'un passage : base de 5 à 12, multipliée par la caméra ou le partage d'écran (×1,3 ; ×1,6 pour les deux).
function tirerXpVocal(member) {
  const base = Math.floor(Math.random() * (12 - 5 + 1)) + 5;
  const cam = Boolean(member.voice?.selfVideo);
  const partage = Boolean(member.voice?.streaming);
  let mult = 1;
  if (cam && partage) mult = 1.6;
  else if (cam || partage) mult = 1.3;
  return Math.round(base * mult);
}

async function updateUserVoiceTime(userId, serverId, durationInSeconds, jusquA) {
  try {
    await ajouterTempsVocal(User, { userID: userId, serverID: serverId, secondes: durationInSeconds, jusquA });
  } catch (error) {
    console.error("[VOICE STATE] Erreur lors de la mise à jour du temps vocal :", error);
  }
}

async function addExperience(member, serverId, xpToAdd) {
  if (!member) return;
  try {
    const user = await ajouterXp(User, { userID: member.id, serverID: serverId, xp: xpToAdd });
    if (!user) {
      console.error(`[ADD XP VOCAL] Utilisateur non trouvé: ${member.id} / ${serverId}`);
      return;
    }

    await levelUp({ guild: member.guild, member, author: member.user }, user, user.xp, { gainAtomique: true });
  } catch (error) {
    console.error('[ADD XP VOCAL] Erreur lors de l\'ajout de l\'expérience:', error);
  }
}

module.exports = {
  voiceUsers,
  initializeXpDistributionInterval,
  restaurerSuiviVocal,
  traiterVocal,
  updateUserVoiceTime,
  unmuteRequests,
};
