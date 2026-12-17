const { journaliserErreur } = require("./utils/erreurs");
const { EmbedBuilder } = require('discord.js');
const { requeteJson } = require('./utils/http');
const config = require("./config.json");
const { clientId, clientSecret } = config.twitch;

const TwitchStreamers = require('./models/TwitchStreamers');
const ServerConfig    = require("./models/serverConfig");
const { delaiInactiviteJours, doitExpirerAnnonce } = require("./utils/twitchInactivite");
const { rafraichirMembresEquipes, loginsDesEquipes, passageEquipes, lireReponseEquipe } = require("./utils/equipesTwitch");
const { creerGestionnaireEventSub } = require("./utils/eventsubTwitch");
const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const TWITCH_BASE_API  = 'https://api.twitch.tv/helix';
const CHECK_INTERVAL   = 60 * 1000;

const SPECIAL_STREAMERS = {
  "tbmpqf": "717117472355909693",
};

let twitchHeaders = null;

async function getTwitchAccessToken() {
  try {
    const url = `${TWITCH_TOKEN_URL}?client_id=${clientId}&client_secret=${clientSecret}&grant_type=client_credentials`;
    const data = await requeteJson(url, { methode: 'POST' });
    return data.access_token;
  } catch (error) {
    console.error('[TWITCH] Erreur token:', error?.response?.status, error?.response?.data || error.message);
    return null;
  }
}

async function initializeTwitchHeaders() {
  const accessToken = await getTwitchAccessToken();
  if (!accessToken) {
    console.error("[TWITCH] Token introuvable (clientId/clientSecret ?)");
    twitchHeaders = null;
    return;
  }
  twitchHeaders = {
    'Client-ID': clientId,
    'Authorization': `Bearer ${accessToken}`,
  };
}

async function twitchGet(endpoint, params = {}, retries = 2) {
  if (!twitchHeaders) await initializeTwitchHeaders();

  try {
    const url = new URL(`${TWITCH_BASE_API}/${endpoint}`);
    // Un paramètre tableau devient une répétition (user_login=a&user_login=b), comme le veut l'API Twitch.
    Object.entries(params).forEach(([k, v]) => {
      for (const valeur of Array.isArray(v) ? v : [v]) url.searchParams.append(k, valeur);
    });
    const corps = await requeteJson(url.toString(), { headers: twitchHeaders });
    return corps?.data || [];
  } catch (err) {
    const status = err?.response?.status;
    const code   = err?.code;

    if (status === 401 && retries > 0) {
      await initializeTwitchHeaders();
      return twitchGet(endpoint, params, retries - 1);
    }

    if ((status === 503 || status === 502) && retries > 0) {
      await new Promise(r => setTimeout(r, 1500));
      return twitchGet(endpoint, params, retries - 1);
    }

    if ((code === 'EAI_AGAIN' || code === 'ENOTFOUND') && retries > 0) {
      await new Promise(r => setTimeout(r, 2000));
      return twitchGet(endpoint, params, retries - 1);
    }

    console.error(
      `[TWITCH] GET ${endpoint} erreur:`,
      status ?? code,
      err?.response?.data || err.message
    );

    // null : la requête a échoué. À ne pas confondre avec une liste vide, qui veut dire « hors ligne ».
    return null;
  }
}

// Twitch accepte jusqu'à 100 user_login par requête « streams ».
const LOGINS_PAR_REQUETE = 100;

// Interroge Twitch par lots de 100 logins. Renvoie une Map login → flux (null = hors ligne).
// Un login absent de la Map n'a pas eu de réponse (lot en échec) : il n'est compté ni hors ligne ni en live.
async function interrogerTwitchPourLogins(logins) {
  const reponses = new Map();
  const uniques = [...new Set(logins)];
  for (let i = 0; i < uniques.length; i += LOGINS_PAR_REQUETE) {
    const lot = uniques.slice(i, i + LOGINS_PAR_REQUETE);
    const streams = await twitchGet('streams', { user_login: lot }, 1);
    if (streams === null) continue;
    const parLogin = new Map(streams.map((flux) => [String(flux.user_login).toLowerCase(), flux]));
    for (const login of lot) reponses.set(login, parLogin.get(login) ?? null);
  }
  return reponses;
}

// Les streamers de tous les serveurs donnés, en une seule série d'appels : un login suivi sur plusieurs serveurs n'est demandé qu'une fois.
async function interrogerTwitchPourServeurs(serverIDs) {
  const entrees = await TwitchStreamers.find({ serverID: { $in: serverIDs } });
  return interrogerTwitchPourLogins(entrees.map((entree) => (entree.twitchUsername || '').toLowerCase()).filter(Boolean));
}

// --- Équipes Twitch (utils/equipesTwitch.js) ---

// Une équipe par son nom, membres inclus (API Teams). Statut : 'ok', 'introuvable' (404) ou 'indisponible'.
async function lireEquipeTwitch(nom) {
  if (!twitchHeaders) await initializeTwitchHeaders();
  if (!twitchHeaders) return { statut: 'indisponible' };
  const url = new URL(`${TWITCH_BASE_API}/teams`);
  url.searchParams.set('name', nom);
  try {
    return lireReponseEquipe(await requeteJson(url.toString(), { headers: twitchHeaders }), nom);
  } catch (erreur) {
    const status = erreur?.response?.status;
    if (status === 404) return { statut: 'introuvable' };
    if (status === 401) twitchHeaders = null; // le prochain appel renouvelle le jeton
    console.error('[TWITCH] Équipe', nom, ':', status ?? erreur?.code ?? erreur.message);
    return { statut: 'indisponible' };
  }
}

// Logins des streamers suivis, par serveur : un membre déjà suivi comme streamer n'est pas annoncé deux fois.
async function streamersParServeur(serverIDs) {
  const entrees = await TwitchStreamers.find({ serverID: { $in: serverIDs } });
  const parServeur = new Map();
  for (const entree of entrees) {
    if (!parServeur.has(entree.serverID)) parServeur.set(entree.serverID, new Set());
    parServeur.get(entree.serverID).add((entree.twitchUsername || '').toLowerCase());
  }
  return parServeur;
}

// Membres des équipes relus si besoin, puis une série d'appels dédiée à leurs logins. Un échec est journalisé : il
// n'empêche ni les streamers, ni les passages suivants.
async function passerEquipes(bot, serverIDs, maintenant) {
  try {
    await rafraichirMembresEquipes({ serverIDs, lire: lireEquipeTwitch, maintenant });
    const logins = await loginsDesEquipes(serverIDs);
    if (logins.length === 0) return;
    const reponses = await interrogerTwitchPourLogins(logins);
    const exclusParServeur = await streamersParServeur(serverIDs);
    await passageEquipes({ bot, serverIDs, reponses, exclusParServeur });
  } catch (erreur) {
    console.error('[TWITCH] Équipes :', erreur);
  }
}

/* ================= HELPERS ================= */

async function getUserID(username) {
  const data = await twitchGet('users', { login: username });
  return data?.[0]?.id || null;
}

async function getUserProfilePic(username) {
  const data = await twitchGet('users', { login: username });
  return data?.[0]?.profile_image_url || null;
}

async function getLiveStreamThumbnailByUsername(username) {
  const userId = await getUserID(username);
  if (!userId) return null;

  const streams = await twitchGet('streams', { user_id: userId });
  if (!streams?.length) return '';
  const t = streams[0]?.thumbnail_url || '';
  return t ? t.replace('{width}', '640').replace('{height}', '360').concat(`?t=${Date.now()}`) : '';
}

async function getGameName(gameId) {
  const games = await twitchGet('games', { id: gameId });
  return games?.[0]?.name || 'Nom de jeu inconnu';
}

async function getGameThumbnailUrl(gameId) {
  const games = await twitchGet('games', { id: gameId });
  const url = games?.[0]?.box_art_url || null;
  return url ? url.replace('{width}', '285').replace('{height}', '380') : null;
}

function getStreamDuration(startTime) {
  if (!startTime) return '00 heure 00 minute';
  const end = new Date();
  const ms  = end - new Date(startTime);
  const h   = Math.floor(ms / 3_600_000);
  const m   = Math.floor((ms % 3_600_000) / 60_000);
  const hourLabel   = h > 1 ? 'heures' : 'heure';
  const minuteLabel = m > 1 ? 'minutes' : 'minute';
  return `${String(h).padStart(2,'0')} ${hourLabel} ${String(m).padStart(2,'0')} ${minuteLabel}`;
}

async function resolveLiveRole(guild, serverConfig) {
  try {
    if (!guild || !serverConfig) return null;

    if (serverConfig.TwitchRoleID) {
      const byId = guild.roles.cache.get(serverConfig.TwitchRoleID)
        || await guild.roles.fetch(serverConfig.TwitchRoleID).catch(() => null);
      if (byId) return byId;
    }
  
    if (serverConfig.TwitchRoleName) {
      const byName = guild.roles.cache.find(r => r.name === serverConfig.TwitchRoleName);
      if (byName) return byName;
    }
    return null;
  } catch {
    return null;
  }
}

async function setLiveRole(member, role, shouldHave) {
  if (!member || !role) return;
  if (shouldHave) {
    if (!member.roles.cache.has(role.id)) {
      await member.roles.add(role).catch(journaliserErreur("twitch : attribution du rôle en direct"));
    }
  } else {
    if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role).catch(journaliserErreur("twitch : retrait du rôle en direct"));
    }
  }
}

// Le rôle streamer part dès que le streamer n'est plus en live, sans délai. Appelé à chaque passage hors ligne :
// un rôle resté après un redémarrage est donc retiré au passage suivant.
async function retirerRoleLive(member, guild, serverConfig) {
  if (!member) return;
  const liveRole = await resolveLiveRole(guild, serverConfig);
  await setLiveRole(member, liveRole, false);
}

// Le rôle streamer est donné tant que le streamer est en live. Sans effet si le membre l'a déjà.
async function donnerRoleLive(member, guild, serverConfig) {
  if (!member) return;
  const liveRole = await resolveLiveRole(guild, serverConfig);
  await setLiveRole(member, liveRole, true);
}

async function initializeStreamers(serverID) {
  const streamersFromDB = await TwitchStreamers.find({ serverID });
  return streamersFromDB.map(s => ({
    twitchUsername: s.twitchUsername,
    isLive: s.isLive,
    lastMessageId: s.lastMessageId,
    startedAt: s.startedAt || null,
    currentTitle: null,
    currentViewersCount: null,
    currentGameName: s.currentGameName || null,
    peakViewersCount: s.peakViewersCount || 0,
    twitchChannelID: s.TwitchChannelID,
  }));
}

async function handleStreamerLive(streamData, streamerEntry, member, channel, data, bot, serverConfig) {
  try {
    const [pp, gameName, gameThumb, liveThumb] = await Promise.all([
      getUserProfilePic(streamData.user_login),
      getGameName(streamData.game_id),
      getGameThumbnailUrl(streamData.game_id),
      getLiveStreamThumbnailByUsername(streamData.user_login),
    ]);

    // Pic de spectateurs : il ne fait que monter pendant le live. Le début est celui annoncé par Twitch.
    const debut = streamData.started_at ? new Date(streamData.started_at) : new Date();
    const pic = streamData.viewer_count || 0; // un nouveau live repart du nombre de spectateurs actuel

    const liveEmbed = new EmbedBuilder()
      .setColor('#9146FF')
      .setAuthor({
        name: streamData.user_name,
        iconURL: pp || undefined,
        url: `https://www.twitch.tv/${streamData.user_login}`
      })
      .setTitle(streamData.title || 'En Live !')
      .setURL(`https://www.twitch.tv/${streamData.user_login}`)
      .setThumbnail(gameThumb || null)
      .setDescription(`𝐋ive sur 𝐓𝐖𝐈𝐓𝐂𝐇 !\n@here ➠ 𝐃onne-lui de la force.`)
      .setImage(liveThumb || null)
      .addFields(
        { name: '🎮丨Jeu', value: gameName || '𝐍on précisé', inline: true },
        { name: '👀丨Spectateurs', value: `${streamData.viewer_count || 0}`, inline: true },
        { name: '🏆丨Pic', value: `${pic}`, inline: true },
        { name: '🕐丨Depuis', value: `<t:${Math.floor(debut.getTime() / 1000)}:R>`, inline: true }
      )
      .setTimestamp()
      .setFooter({ text: `𝐓witch`, iconURL: 'https://seeklogo.com/images/T/twitch-logo-4931D91F85-seeklogo.com.png' });

    if (data.lastMessageId) {
      try {
        const oldMsg = await channel.messages.fetch(data.lastMessageId);
        if (oldMsg) await oldMsg.delete().catch(journaliserErreur("twitch : suppression de l'ancienne annonce"));
      } catch {}
    }

    const newMessage = await channel.send({ embeds: [liveEmbed] });
    data.lastMessageId = newMessage.id;

    data.isLive = true;
    // Le compteur part du début du live annoncé par Twitch, et non de l'heure de détection : un redémarrage ne le remet pas à zéro.
    data.startedAt = debut;
    data.currentTitle = streamData.title || '';
    data.currentViewersCount = streamData.viewer_count || 0;
    data.currentGameName = gameName || null;
    data.peakViewersCount = pic;

    streamerEntry.lastMessageId = data.lastMessageId;
    streamerEntry.isLive = true;
    streamerEntry.startedAt = data.startedAt;
    streamerEntry.currentTitle = data.currentTitle;
    streamerEntry.currentGameName = data.currentGameName;
    streamerEntry.peakViewersCount = pic;
    await streamerEntry.save();

    const liveRole = await resolveLiveRole(channel.guild, serverConfig);
    await setLiveRole(member, liveRole, true);

  } catch (error) {
    console.error(`[TWITCH] handleStreamerLive erreur:`, error?.message);
  }
}

async function handleStreamerOffline(streamerEntry, channel, data, bot) {
  try {
    const duration = getStreamDuration(data.startedAt);
    const profilePic = await getUserProfilePic(streamerEntry.twitchUsername);

    const jeu = data.currentGameName || streamerEntry.currentGameName || '𝐍on précisé';
    const titre = data.currentTitle || streamerEntry.currentTitle || '';
    const pic = data.peakViewersCount || streamerEntry.peakViewersCount || 0;
    const debut = data.startedAt ? Math.floor(new Date(data.startedAt).getTime() / 1000) : null;
    const fin = Math.floor(Date.now() / 1000);

    const offlineEmbed = new EmbedBuilder()
      .setColor('#9146FF')
      .setAuthor({
        name: streamerEntry.twitchUsername,
        iconURL: profilePic || undefined,
        url: `https://www.twitch.tv/${streamerEntry.twitchUsername}`
      })
      .setTitle('🏁丨𝐋ive terminé')
      .setURL(`https://www.twitch.tv/${streamerEntry.twitchUsername}`)
      .setDescription(
        (titre ? `> **${titre}**\n\n` : '') +
        `𝐈l était en live pendant \`${duration}\`.\n\n𝐌ais il revient prochainement pour de nouvelles aventures !`
      )
      .setThumbnail('https://i.postimg.cc/7hxqQGnS/5d9ce0bf-f54e-414a-acd8-92676df5b001.png')
      .addFields(
        { name: '🎮丨Jeu', value: jeu, inline: true },
        { name: '👀丨Pic', value: `${pic} spectateur${pic > 1 ? 's' : ''}`, inline: true },
        { name: '⏱️丨Durée', value: duration, inline: true },
        { name: '🕐丨Début', value: debut ? `<t:${debut}:t>` : '—', inline: true },
        { name: '🏁丨Fin', value: `<t:${fin}:t>`, inline: true }
      )
      .setTimestamp()
      .setFooter({ text: `𝐓witch`, iconURL: 'https://seeklogo.com/images/T/twitch-logo-4931D91F85-seeklogo.com.png' });

    if (data.lastMessageId) {
      try {
        const msg = await channel.messages.fetch(data.lastMessageId);
        if (msg?.author?.id === bot.user.id) {
          await msg.edit({ embeds: [offlineEmbed] }).catch(journaliserErreur("twitch : mise à jour de l'annonce hors ligne"));
        }
      } catch {}
    }

    data.isLive = false;
    data.startedAt = null;
    data.currentTitle = null;
    data.currentViewersCount = null;

    streamerEntry.isLive = false;
    streamerEntry.startedAt = null;
    streamerEntry.lastMessageId = data.lastMessageId;
    // Le délai sans live (message de live) part de la fin de ce live. Le rôle, lui, part dès maintenant (voir retirerRoleLive).
    streamerEntry.lastLiveAt = new Date();
    await streamerEntry.save();

  } catch (error) {
    console.error(`[TWITCH] handleStreamerOffline erreur:`, error?.message);
  }
}

// Passé le délai du serveur sans live, le message de live laissé dans le salon est supprimé.
// Sans délai (« Jamais ») ou streamer en live : rien ne se passe. Une fois fait, le passage suivant ne touche à rien.
// Le rôle streamer n'est pas géré ici : il part dès la fin du live (voir retirerRoleLive).
async function verifierMessageLive({ streamerEntry, bot, channel, data, serverConfig, maintenant = Date.now() }) {
  try {
    const jours = delaiInactiviteJours(serverConfig);
    if (!jours || streamerEntry.isLive) return;

    // Streamer sans date connue (données d'avant cette version) : le délai commence maintenant.
    if (!streamerEntry.lastLiveAt) {
      streamerEntry.lastLiveAt = new Date(maintenant);
      await streamerEntry.save();
      return;
    }
    if (!doitExpirerAnnonce({ enLive: false, dernierLive: streamerEntry.lastLiveAt, maintenant, jours })) return;

    const idMessage = data?.lastMessageId || streamerEntry.lastMessageId;
    if (!idMessage) return;

    const message = await channel.messages.fetch(idMessage).catch(() => null);
    if (message?.author?.id === bot.user.id) await message.delete().catch(journaliserErreur("twitch : suppression de l'annonce"));

    if (data) data.lastMessageId = null;
    streamerEntry.lastMessageId = null;
    await streamerEntry.save();
    console.log(`[TWITCH] ${streamerEntry.twitchUsername} : ${jours} jour(s) sans live, message de live supprimé.`);
  } catch (error) {
    console.error(`[TWITCH] verifierMessageLive erreur:`, error?.message);
  }
}

async function updateLiveStreamInfo(streamData, streamerEntry, channel, data) {
  try {
    const streamTitle   = streamData.title || '';
    const viewersCount  = streamData.viewer_count || 0;

    if (data.currentTitle === streamTitle && data.currentViewersCount === viewersCount) return;

    const [gameName, profilePic, streamThumb, gameThumb] = await Promise.all([
      getGameName(streamData.game_id),
      getUserProfilePic(streamData.user_login),
      getLiveStreamThumbnailByUsername(streamData.user_login),
      getGameThumbnailUrl(streamData.game_id),
    ]);

    // Pic de spectateurs : il ne fait que monter pendant le live. Il est enregistré pour le message de fin.
    const pic = Math.max(data.peakViewersCount || 0, viewersCount);
    const debutUnix = data.startedAt ? Math.floor(new Date(data.startedAt).getTime() / 1000) : null;

    const liveEmbed = new EmbedBuilder()
      .setColor('#9146FF')
      .setAuthor({
        name: streamData.user_name,
        iconURL: profilePic || undefined,
        url: `https://www.twitch.tv/${streamData.user_login}`
      })
      .setTitle(streamTitle || 'En Live !')
      .setURL(`https://www.twitch.tv/${streamData.user_login}`)
      .setDescription(`𝐌aintenant en Live sur 𝐓𝐖𝐈𝐓𝐂𝐇 !\n@here ➠ 𝐕ient on lui donne de la force.`)
      .setThumbnail(gameThumb || null)
      .addFields(
        { name: '🎮丨Jeu', value: gameName || '𝐍on précisé', inline: true },
        { name: '👀丨Spectateurs', value: `${viewersCount}`, inline: true },
        { name: '🏆丨Pic', value: `${pic}`, inline: true },
        { name: '🕐丨Depuis', value: debutUnix ? `<t:${debutUnix}:R>` : '—', inline: true }
      )
      .setImage(streamThumb || null)
      .setTimestamp()
      .setFooter({ text: `𝐓witch`, iconURL: 'https://seeklogo.com/images/T/twitch-logo-4931D91F85-seeklogo.com.png' });

    if (!data.lastMessageId) return;
    const messageToUpdate = await channel.messages.fetch(data.lastMessageId).catch(() => null);
    if (!messageToUpdate) return;

    await messageToUpdate.edit({ embeds: [liveEmbed] }).catch(journaliserErreur("twitch : mise à jour de l'annonce en direct"));
    data.currentTitle = streamTitle;
    data.currentViewersCount = viewersCount;
    data.peakViewersCount = pic;
    data.currentGameName = gameName || null;

    // Titre, jeu et pic sont enregistrés quand ils changent : le message de fin de live les reprend.
    if (streamerEntry.peakViewersCount !== pic || streamerEntry.currentTitle !== streamTitle || streamerEntry.currentGameName !== data.currentGameName) {
      streamerEntry.peakViewersCount = pic;
      streamerEntry.currentTitle = streamTitle;
      streamerEntry.currentGameName = data.currentGameName;
      await streamerEntry.save();
    }

  } catch (error) {
    console.error(`[TWITCH] updateLiveStreamInfo erreur:`, error?.message);
  }
}

// Un passage pour un serveur. `demarrage` : un live déjà en cours est seulement noté, sans annonce (voir creerSuiviPassages).
// Renvoie true si Twitch a répondu pour tous les streamers ; sinon, le passage suivant réessaie.
async function checkMultipleStreamers(bot, serverID, { demarrage = false, reponses = null } = {}) {
  const streamers = await initializeStreamers(serverID);
  if (!streamers?.length) return true;

  const guild = bot.guilds.cache.get(serverID);
  if (!guild) return true;

  const serverConfig = await ServerConfig.findOne({ serverID });
  if (!serverConfig || !serverConfig.TwitchChannelID) return true;

  // Sans réponses fournies (appel direct), le serveur interroge Twitch lui-même, par lots de 100.
  const fluxParLogin = reponses ?? await interrogerTwitchPourLogins(streamers.map((s) => (s.twitchUsername || '').toLowerCase()));
  let complet = true;

  for (const streamerData of streamers) {
    const twitchUsername = (streamerData.twitchUsername || '').toLowerCase();
    const targetChannelId = SPECIAL_STREAMERS[twitchUsername] || serverConfig.TwitchChannelID;
    const channel = guild.channels.cache.get(targetChannelId);
    if (!channel) continue;

    const streamerEntry = await TwitchStreamers.findOne({ twitchUsername: streamerData.twitchUsername, serverID });
    if (!streamerEntry) continue;

    const member = streamerEntry.discordUserID
      ? (guild.members.cache.get(streamerEntry.discordUserID)
        || await guild.members.fetch(streamerEntry.discordUserID).catch(() => null))
      : null;

    // Pas de réponse pour ce login (lot en échec) : on ne conclut ni « hors ligne » ni « en live ». Le passage suivant réessaiera.
    if (!fluxParLogin.has(twitchUsername)) {
      complet = false;
      continue;
    }

    const streamData = fluxParLogin.get(twitchUsername);

    if (!streamData) {
      if (streamerData.isLive) {
        await handleStreamerOffline(streamerEntry, channel, streamerData, bot);
      }
      // Hors ligne confirmé : le rôle part tout de suite. Le message de live suit son propre délai.
      await retirerRoleLive(member, guild, serverConfig);
      await verifierMessageLive({ streamerEntry, bot, channel, data: streamerData, serverConfig });
      continue;
    }

    if (!streamerData.isLive) {
      if (!demarrage) {
        await handleStreamerLive(streamData, streamerEntry, member, channel, streamerData, bot, serverConfig);
      } else {
        // Démarrage : le live a commencé pendant que le bot était éteint. Pas d'annonce ; le rôle est donné au passage suivant.
        streamerEntry.isLive = true;
        streamerEntry.startedAt = new Date(streamData.started_at);
        streamerEntry.peakViewersCount = streamData.viewer_count || 0; // un nouveau live repart du nombre de spectateurs actuel
        await streamerEntry.save();
      }
    } else {
      // Le rôle est donné à chaque passage pendant le live : ça couvre le démarrage et un membre absent du cache à l'annonce.
      await donnerRoleLive(member, guild, serverConfig);
      // Le début du live est celui annoncé par Twitch : si la date manque en base, on la complète.
      if (!streamerEntry.startedAt) {
        streamerEntry.startedAt = new Date(streamData.started_at || Date.now());
        streamerData.startedAt = streamerEntry.startedAt;
        await streamerEntry.save();
      }
      await updateLiveStreamInfo(streamData, streamerEntry, channel, streamerData);
    }
  }
  return complet;
}

// Phase de démarrage : un live déjà en cours au démarrage est seulement noté, sans annonce. Elle prend fin au premier
// passage où Twitch a répondu pour tous les streamers, et au plus tard 10 minutes après le démarrage : un streamer qui
// ne répond jamais ne doit pas bloquer les annonces des autres.
const FIN_DEMARRAGE_MAX_MS = 10 * 60 * 1000;

// Suivi des passages : un passage ne se lance jamais pendant un autre (un passage plus long que l'intervalle attend le
// suivant). La phase de démarrage est gérée ici, sans minuteur fixe : elle dépend de la réponse de Twitch.
function creerSuiviPassages(debut = Date.now()) {
  let passageEnCours = false;
  let demarrageTermine = false;

  return {
    async passage(bot, maintenant = Date.now()) {
      if (passageEnCours) return;
      passageEnCours = true;
      try {
        const demarrage = !demarrageTermine && maintenant - debut < FIN_DEMARRAGE_MAX_MS;
        const serveurs = [...bot.guilds.cache.values()];
        // Une seule série d'appels Twitch pour tous les serveurs : chaque login n'est demandé qu'une fois par passage.
        let reponses;
        try {
          reponses = await interrogerTwitchPourServeurs(serveurs.map((guild) => guild.id));
        } catch (erreur) {
          console.error('[TWITCH] Interrogation groupée :', erreur);
          return;
        }
        let complet = true;
        let verifies = 0;
        for (const guild of serveurs) {
          try {
            complet = (await checkMultipleStreamers(bot, guild.id, { demarrage, reponses })) && complet;
            verifies++;
          } catch (erreur) {
            complet = false;
            console.error(`[TWITCH] Passage du serveur ${guild.id} :`, erreur);
          }
        }
        await passerEquipes(bot, serveurs.map((guild) => guild.id), maintenant);
        if (verifies > 0 && complet) demarrageTermine = true;
      } finally {
        passageEnCours = false;
      }
    },
  };
}

// EventSub WebSocket (utils/eventsubTwitch.js) : une notification de passage en direct appelle `signal`, qui lance un
// passage tout de suite. Le jeton et l'état sont en base, le modèle est chargé ici pour que les tests n'en dépendent pas.
function demarrerEventSubTwitch(signal) {
  const JetonEventSub = require("./models/jetonEventSubTwitch");
  const gestionnaire = creerGestionnaireEventSub({
    clientId,
    clientSecret,
    requete: requeteJson,
    jetons: {
      lire: async () => (await JetonEventSub.findOne({ cle: "principal" }).lean())?.refreshToken ?? null,
      enregistrer: (refreshToken) => JetonEventSub.updateOne(
        { cle: "principal" },
        { $set: { refreshToken, misAJourLe: new Date() } },
        { upsert: true },
      ),
    },
    loginsSuivis: () => TwitchStreamers.distinct("twitchUsername"),
    signal,
  });
  gestionnaire.demarrer().catch(journaliserErreur("twitch : EventSub"));
}

// Lancé depuis l'événement ready : un second appel ne crée pas un second suivi (donc pas de passages en parallèle).
let suiviLance = false;
async function startTwitchCheck(bot) {
  if (suiviLance) return;
  suiviLance = true;
  initializeTwitchHeaders().catch(journaliserErreur("twitch : initialisation des en-têtes"));

  const suivi = creerSuiviPassages();
  suivi.passage(bot).catch(journaliserErreur("twitch : passage"));
  setInterval(() => {
    suivi.passage(bot).catch(journaliserErreur("twitch : passage"));
  }, CHECK_INTERVAL);

  // Désactivé tant que config.twitch.eventsub n'est pas true (voir README, section EventSub).
  if (config.twitch.eventsub === true) {
    demarrerEventSubTwitch(() => suivi.passage(bot).catch(journaliserErreur("twitch : passage (EventSub)")));
  }
}

module.exports = { startTwitchCheck, checkMultipleStreamers, handleStreamerOffline, verifierMessageLive, creerSuiviPassages, lireEquipeTwitch };
