const { journaliserErreur } = require("./utils/erreurs");
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const Music = require("./models/music");
const { extracteurYtDlp } = require("./utils/distube");
const { rechercher, meilleurResultat, lireLien, raisonIndisponible } = require("./utils/recherche");
const Genius = require('genius-lyrics');
const config = require("./config.json");
const Client = new Genius.Client(config.genius_api);

// Salon réservé aux demandes de musique.
const SALON_MUSIQUE_ID = '1136327173343559810';
const DELAI_MESSAGE_MS = 5000;
// Nombre maximal de musiques gardées dans l'historique AutoDJ d'un serveur (les plus anciennes sont oubliées).
const HISTORIQUE_AUTODJ_MAX = 200;
// Adresse web : elle est lue directement, sans recherche.
const LIEN_WEB = /^https?:\/\/\S+$/i;

// Retire du titre le bruit habituel des clips (parenthèses, « Official Video »…).
const nettoyerTitre = (titre = '') => String(titre)
  .replace(/\([^)]*\)/g, '')
  .replace(/\[[^\]]*\]/g, '')
  .replace(/\{[^}]*\}/g, '')
  .replace(/\b(official|video|4k|hd|lyrics|ft\.|feat\.|remastered|audio)\b/gi, '')
  .replace(/\s{2,}/g, ' ')
  .trim();

// Musique créée à partir d'informations déjà connues : DisTube ne relance pas yt-dlp pour la lire.
const versChanson = (info, membre) => extracteurYtDlp.creerChanson(info, { member: membre });

// `distube` est créé dans index.js : une seule instance DisTube pour tout le bot.
module.exports = (bot, distube) => {
  let EMBED_UPDATE_LOCK = false;

  const autoDjEnabled = new Map();
  const autoDjHistory = new Map();
  const lastPlayedSong = new Map();
  const isAutoOn = (gid) => autoDjEnabled.get(gid) === true;
  const setAuto = (gid, v) => autoDjEnabled.set(gid, !!v);
  // Le mode AutoDJ est gardé en base (champ autoDj du document du serveur) : il survit aux redémarrages.
  // Les écritures d'un même serveur se suivent, pour que la dernière valeur écrite soit la bonne.
  const ecrituresAutoDj = new Map();
  function enregistrerAutoDj(gid, actif) {
    const suivant = (ecrituresAutoDj.get(gid) ?? Promise.resolve())
      .then(() => Music.updateOne({ serverId: gid }, { $set: { autoDj: actif } }, { upsert: true }));
    ecrituresAutoDj.set(gid, suivant.catch(() => { })); // Chaîne de file : garde la file vivante ; l'erreur reste à celui qui attend le résultat.
    return suivant;
  }
  // Au démarrage, le mode activé avant le redémarrage est rétabli.
  Music.find({ autoDj: true })
    .then((documents) => documents.forEach((doc) => setAuto(doc.serverId, true)))
    .catch((erreur) => console.error("[MUSIC] Lecture du mode AutoDJ impossible :", erreur));

  const DEFAULT_THUMB = "https://yt3.googleusercontent.com/ytc/APkrFKb-qzXQJhx650-CuoonHAnRXk2_wTgHxqcpXzxA_A=s900-c-k-c0x00ffffff-no-rj";

  function getSongThumb(input) {
    let url = null;
    const song = (input && typeof input === 'object') ? input : null;

    if (song) {
      url = song.thumbnail || song.thumbnailUrl || song.thumbnailURL ||
        (Array.isArray(song.thumbnails) && song.thumbnails[0]?.url) || null;
      if (!url && song.url) {
        const id = youtubeIdFromUrl(song.url);
        if (id) url = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
      }
      if (!url && song.id) {
        url = `https://i.ytimg.com/vi/${song.id}/hqdefault.jpg`;
      }
    } else if (typeof input === 'string') {
      const id = youtubeIdFromUrl(input);
      if (id) url = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    }

    return url || DEFAULT_THUMB;
  }

  function youtubeIdFromUrl(url = "") {
    try {
      if (!url) return null;
      const m1 = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/i);
      if (m1) return m1[1];
      const m2 = url.match(/[?&]v=([A-Za-z0-9_-]{6,})/i);
      if (m2) return m2[1];
      return null;
    } catch {
      return null;
    }
  }

  function canonicalSongId(songOrUrl) {
    if (!songOrUrl) return null;
    if (typeof songOrUrl === 'string') return youtubeIdFromUrl(songOrUrl) || songOrUrl.trim();
    return youtubeIdFromUrl(songOrUrl.url) || songOrUrl.id || songOrUrl.streamURL || null;
  }

  function rememberPlay(gid, songOrUrl) {
    const id = canonicalSongId(songOrUrl);
    if (!id) return;
    if (!autoDjHistory.has(gid)) autoDjHistory.set(gid, new Set());
    const historique = autoDjHistory.get(gid);
    historique.add(String(id));
    // Un Set garde l'ordre d'arrivée : on oublie la plus ancienne quand il devient trop grand.
    if (historique.size > HISTORIQUE_AUTODJ_MAX) historique.delete(historique.values().next().value);
  }

  const looksLikeOfficialMusic = (title = "") => {
    const t = String(title).toLowerCase();
    const bad = /(live|cover|lyrics?|instrumental|remix|nightcore|sped ?up|slowed|8d|mix|compilation)/i;
    const good = /(official|audio|topic)/i;
    return !bad.test(t) || good.test(t);
  };

  function normalizeTitle(t = "") {
    return String(t)
      .toLowerCase()
      .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, " ")
      .replace(/\b(official|video|4k|hd|lyrics?|ft\.?|feat\.?|remaster(?:ed)?|audio|topic)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const TITLE_STOP = new Set([
    'official', 'lyrics', 'audio', 'topic', 'remix', 'mix', 'edit', 'version', 'live', 'cover',
    'video', 'hd', '4k', 'feat', 'ft', 'pt', 'part', 'instrumental',
    'everyday', 'normal', 'guy', 'crew'
  ]);

  function tokensFromTitle(t = "") {
    const base = normalizeTitle(t)
      .replace(/[^a-z0-9\s]/gi, " ")
      .replace(/\b(?:pt|part)\s*\d+\b/gi, " ")
      .replace(/\b(ii+|iv|v|vi+|x+)\b/gi, " ")
      .replace(/\b\d+\b/g, " ")
      .trim();
    const toks = base.split(/\s+/).filter(Boolean);
    return toks.filter(tok => tok.length > 1 && !TITLE_STOP.has(tok));
  }

  function seriesKey(t = "") {
    return tokensFromTitle(t).join(' ');
  }

  function jaccardSim(aTokens, bTokens) {
    const A = new Set(aTokens), B = new Set(bTokens);
    let inter = 0; for (const x of A) if (B.has(x)) inter++;
    const union = A.size + B.size - inter;
    return union ? inter / union : 0;
  }

  function tooSimilarTitle(a = "", b = "") {
    const ta = tokensFromTitle(a), tb = tokensFromTitle(b);
    if (!ta.length || !tb.length) return false;
    return jaccardSim(ta, tb) >= 0.5;
  }

  // « Artiste - Topic » ou « ArtisteVEVO » : on garde le nom pour chercher d'autres morceaux de l'artiste.
  function nomArtiste(nom = "") {
    return String(nom || "").replace(/\s*-\s*topic$/i, "").replace(/vevo$/i, "").trim() || null;
  }

  // Trois niveaux, du meilleur au dépannage. On cherche d'abord les autres morceaux de l'artiste :
  // une recherche sur le titre ne ramène que des variantes de la même chanson (remix, live, clips...).
  //   1. une autre chanson, clip officiel de préférence : la suite idéale, lancée tout de suite ;
  //   2. une autre chanson avec une étiquette douteuse (cover, lyrics...) ;
  //   3. une variante de la même chanson : en dernier recours, plutôt que de quitter en silence.
  // Jamais proposés : lives, Shorts, mix trop longs, même vidéo et musiques déjà jouées dans le salon.
  async function pickRelatedTrack(guildId, currentSong) {
    try {
      if (!currentSong) return null;

      const { cleanedTitle, artistFromTitle, titleFromTitle, uploader } = parseArtistAndTitle(currentSong);
      const queries = [];
      const artiste = nomArtiste(artistFromTitle || uploader);
      if (artiste) queries.push(artiste);
      if (artistFromTitle && titleFromTitle) queries.push(`${artistFromTitle} ${titleFromTitle}`);
      queries.push(cleanedTitle);
      if (uploader) queries.push(`${cleanedTitle} ${uploader}`);

      const seen = autoDjHistory.get(guildId) || new Set();
      const currentId = canonicalSongId(currentSong);
      const currentTitle = currentSong?.name || currentSong?.title || "";
      const queue = distube.getQueue(guildId);
      const recent = (queue?.previousSongs || []).slice(-4).map(s => s?.name || s?.title || "");
      const series = [currentTitle, ...recent].map(seriesKey).filter(Boolean);
      const memeChanson = (titre) => series.includes(seriesKey(titre));
      const procheDeLaPrecedente = (titre) => tooSimilarTitle(titre, currentTitle) || recent.some(t => tooSimilarTitle(titre, t));
      const candidat = (v) => ({ url: v.webpage_url, title: v.title, info: v });

      const trouvees = [];
      for (const q of [...new Set(queries)].filter(Boolean)) {
        let videos;
        try {
          videos = await rechercher(q, { limite: 10 });
        } catch (_) {
          continue;
        }

        for (const v of videos) {
          if (v.is_live || !(v.duration >= 90 && v.duration <= 600)) continue;
          const vid = v.id;
          if (vid && (vid === currentId || seen.has(String(vid)))) continue;

          const titre = v.title || "";
          if (memeChanson(titre)) {
            trouvees.push({ video: v, niveau: 3 });
          } else if (looksLikeOfficialMusic(titre) && !procheDeLaPrecedente(titre)) {
            return candidat(v);
          } else {
            trouvees.push({ video: v, niveau: 2 });
          }
        }
      }

      const choix = trouvees.find(t => t.niveau === 2) || trouvees[0];
      return choix ? candidat(choix.video) : null;
    } catch (_) { }
    return null;
  }

  // Quand la file se termine, l'AutoDJ lance la suite. Renvoie false si rien n'a été lancé : le salon est alors
  // prévenu, puis le bot quitte le vocal, au lieu de partir en silence.
  async function enchainerAutoDj(queue, guildId) {
    const salon = queue.textChannel;
    try {
      const last = lastPlayedSong.get(guildId) || queue.songs?.[0] || null;
      const next = await pickRelatedTrack(guildId, last);
      if (!next) {
        await annoncerDansSalon(salon, ":repeat:丨𝐋'AutoDJ n'a **trouvé aucune musique** à enchaîner. Je quitte le salon vocal.");
        return false;
      }

      const guild = await bot.guilds.fetch(guildId).catch(() => null);
      const vc = guild?.members?.me?.voice?.channel;
      if (!vc) return false;

      await distube.play(vc, versChanson(next.info, guild.members.me), { member: guild.members.me, textChannel: salon });
      return true;
    } catch (e) {
      console.error("[MUSIC] AutoDJ error:", e?.message);
      await annoncerDansSalon(salon, ":x:丨𝐋a musique suivante n'a **pas pu démarrer**. Je quitte le salon vocal.");
      return false;
    }
  }

  function annoncerDansSalon(salon, description) {
    if (typeof salon?.send !== "function") return Promise.resolve(null);
    return salon.send({ embeds: [new EmbedBuilder().setColor("Orange").setDescription(description)] }).catch(() => null);
  }

  function getRequesterId(song) {
    return (
      song?.user?.id ||
      song?.member?.id ||
      song?.metadata?.requestedBy?.id ||
      song?.metadata?.requestedBy ||
      null
    );
  }

  async function purgeLeaverSongs(guildId, userId) {
    const queue = distube.getQueue(guildId);
    if (!queue || !Array.isArray(queue.songs) || queue.songs.length === 0) return;

    const before = queue.songs.length;
    const kept = queue.songs.filter((s, idx) => idx === 0 || getRequesterId(s) !== userId);
    if (kept.length === before) return;

    queue.songs = kept;
    await updateMusicEmbed(queue.textChannel, guildId).catch(journaliserErreur("musique : mise à jour de l'embed"));
  }

  // Durée en secondes → « 03:45 » ou « 1:02:03 ». Une durée inconnue donne « --:-- ».
  const formatDuration = (secondes) => {
    const total = Math.floor(Number(secondes)) || 0;
    if (total <= 0) return '--:--';
    const heures = Math.floor(total / 3600);
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const reste = String(total % 60).padStart(2, '0');
    return heures > 0 ? `${heures}:${minutes}:${reste}` : `${minutes}:${reste}`;
  };

  const pauseIcon = "⏸️";

  async function ackSilently(interaction) {
    if (!interaction.deferred && !interaction.replied) {
      try { await interaction.deferUpdate(); } catch { }
    }
  }

  async function ephemeralError(interaction, content) {
    try { await interaction.followUp({ content, flags: MessageFlags.Ephemeral }); } catch { }
  }

  // DisTube rejoint le salon en casque coupé (selfDeaf par défaut) : le bot a l'air « muet ». On réactive son son au démarrage d'une musique.
  function ouvrirAudio(guildId) {
    try {
      const voix = distube.voices.get(guildId);
      if (!voix) return;
      if (voix.selfDeaf) voix.setSelfDeaf(false);
      if (voix.selfMute) voix.setSelfMute(false);
    } catch (error) {
      console.error("[MUSIC] Impossible de réactiver le son du bot :", error.message);
    }
  }

  function normalizeTitleForLyrics(t) {
    return String(t || '')
      .replace(/\([^)]*\)/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\{[^}]*\}/g, '')
      .replace(/\b(official|video|4k|hd|lyrics?|ft\.?|feat\.?|remaster(?:ed)?)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function parseArtistAndTitle(song) {
    const raw = song?.name || "";
    const cleaned = normalizeTitleForLyrics(raw);
    const dashSplit = cleaned.split(/\s[-–—]\s/);
    let artistFromTitle = null, titleFromTitle = null;

    if (dashSplit.length >= 2) {
      artistFromTitle = dashSplit[0].trim();
      titleFromTitle = dashSplit.slice(1).join(' - ').trim();
    }

    const uploader = song?.uploader?.name || song?.uploader || song?.author || null;

    return {
      cleanedTitle: cleaned,
      artistFromTitle,
      titleFromTitle,
      uploader
    };
  }

  function buildLyricsQueries(song) {
    const { cleanedTitle, artistFromTitle, titleFromTitle, uploader } = parseArtistAndTitle(song);
    const base = [cleanedTitle];

    const candidates = new Set(base);
    if (artistFromTitle && titleFromTitle) {
      candidates.add(`${artistFromTitle} ${titleFromTitle}`);
      candidates.add(`${titleFromTitle} ${artistFromTitle}`);
    }
    if (uploader) {
      candidates.add(`${cleanedTitle} ${uploader}`);
      if (artistFromTitle) candidates.add(`${artistFromTitle} ${cleanedTitle}`);
      if (titleFromTitle) candidates.add(`${titleFromTitle} ${uploader}`);
    }
    return Array.from(candidates).filter(Boolean);
  }

  async function fetchLyricsWithFallbacks(queries) {
    for (const q of queries) {
      try {
        const results = await Client.songs.search(q);
        if (!results || results.length === 0) continue;
        for (const res of results) {
          let text = await res.lyrics();
          if (text && text.length > 0) return { text, title: res.fullTitle };
        }
      } catch (_) { }
    }
    return null;
  }

  const lyricsState = new Map();
  function songKeyOf(song) {
    return canonicalSongId(song) || normalizeTitle(song?.name || song?.title || "");
  }

  async function precheckLyricsForCurrent(guildId, song, textChannel) {
    try {
      const key = songKeyOf(song);
      const cached = lyricsState.get(guildId);
      if (cached && cached.songKey === key) return;

      const queries = buildLyricsQueries(song);
      const best = await fetchLyricsWithFallbacks(queries);
      lyricsState.set(guildId, {
        songKey: key,
        available: !!best,
        title: best?.title || null,
        text: best?.text || null
      });

      if (textChannel) await updateMusicEmbed(textChannel, guildId).catch(journaliserErreur("musique : mise à jour de l'embed"));
    } catch (e) {
      const key = songKeyOf(song);
      lyricsState.set(guildId, { songKey: key, available: false, title: null, text: null });
    }
  }

  async function resetAutoDj(gid) {
    try {
      setAuto(gid, false);
      autoDjHistory.delete(gid);
      lastPlayedSong.delete(gid);
    } catch (_) { }
    await enregistrerAutoDj(gid, false).catch((erreur) => console.error("[MUSIC] Arrêt du mode AutoDJ non enregistré :", erreur));
  }

  distube
    .on('playSong', async (queue, song) => {
      song.name = nettoyerTitre(song.name);

      try { rememberPlay(queue.textChannel.guild.id, song); } catch { }
      lastPlayedSong.set(queue.textChannel.guild.id, song);
      ouvrirAudio(queue.textChannel.guild.id);

      if (!EMBED_UPDATE_LOCK) {
        await updateMusicEmbed(queue.textChannel, queue.textChannel.guild.id);
      }

      precheckLyricsForCurrent(queue.textChannel.guild.id, song, queue.textChannel).catch(journaliserErreur("musique : pré-chargement des paroles"));
    })
    .on('addSong', async (queue, song) => {
      song.name = nettoyerTitre(song.name);

      if (!EMBED_UPDATE_LOCK) {
        await updateMusicEmbed(queue.textChannel, queue.textChannel.guild.id);
      }
    })
    .on('finish', async (queue) => {
      const guildId = queue.textChannel.guild.id;

      // AutoDJ : on enchaîne une musique liée. Si ce n'est pas possible, le salon est prévenu avant le départ.
      if (isAutoOn(guildId) && await enchainerAutoDj(queue, guildId)) {
        await updateMusicEmbed(queue.textChannel, guildId);
        return;
      }

      await updateMusicEmbed(queue.textChannel, guildId);
      disconnectIfEmpty(queue);
    })
    .on('empty', async (queue) => {
      await updateMusicEmbed(queue.textChannel, queue.textChannel.guild.id);
      disconnectIfEmpty(queue);
    })
    .on('disconnect', () => { })
    // DisTube 5 émet (erreur, file d'attente, musique) : le salon se lit sur la file, pas en premier argument.
    .on('error', (error, queue) => {
      const salon = queue?.textChannel;
      console.error(`[MUSIC] Erreur ${error?.errorCode ?? "inconnue"} (${salon?.guild?.name ?? "serveur inconnu"}) :`, error?.message ?? error);
      if (error?.stack) console.error("[MUSIC] stack:", error.stack);

      // Le salon voit pourquoi la musique n'a pas démarré (au lieu d'un bot qui rejoint puis repart sans rien dire).
      const description = error?.errorCode === "YTDLP_ERROR"
        ? ":x:丨𝐂ette musique est **indisponible** (vidéo supprimée, restreinte ou bloquée). Essaie une autre musique."
        : error?.errorCode === "FLUX_REFUSE" || error?.errorCode === "FFMPEG_EXITED"
          ? ":x:丨𝐘ouTube a refusé le flux de cette musique. Essaie une autre musique."
          : ":x:丨𝐔n problème est survenu pendant la lecture. 𝐎n regarde ça !";
      if (typeof salon?.send !== "function") return;
      salon.send({ embeds: [new EmbedBuilder().setColor("Red").setDescription(description)] })
        .then((msg) => setTimeout(() => msg.delete().catch(journaliserErreur("musique : suppression du message d'erreur")), 10000))
        .catch(journaliserErreur("musique : envoi du message d'erreur"));
    });

  bot.on('interactionCreate', async interaction => {
    if (!interaction.isButton()) return;
    const serverId = interaction.guild.id;

    try {
      switch (interaction.customId) {
        case 'PLAY_PAUSE_TOGGLE':
        case 'PLAY_MUSIC':
        case 'PAUSE_MUSIC':
          await handlePlayPauseToggle(interaction, serverId);
          break;
        case 'STOP_MUSIC':
          await handleStopMusic(interaction, serverId);
          break;
        case 'NEXT_MUSIC':
          await handleNextMusic(interaction, serverId);
          break;
        case 'LYRICS_MUSIC':
          await handleLyricsMusic(interaction, serverId);
          break;
        case 'AUTODJ_TOGGLE':
          await handleAutoDjToggle(interaction, serverId);
          break;
      }
    } catch (error) {
      console.error("[MUSIC] Error handling interaction:", error);
    }
  });

  async function handlePlayPauseToggle(interaction, serverId) {
    await ackSilently(interaction);

    const voiceChannel = interaction.member.voice.channel;
    const botVoiceChannel = interaction.guild.members.me.voice.channel;
    const queue = distube.getQueue(serverId);

    if (!voiceChannel) {
      return ephemeralError(interaction, ":microphone2:丨𝐓u dois être dans un salon vocal !");
    }

    // ✅ permissions check
    const perms = voiceChannel.permissionsFor(interaction.guild.members.me);
    if (!perms?.has("Connect") || !perms?.has("Speak")) {
      return ephemeralError(interaction, ":lock:丨Je n'ai pas les permissions nécessaires (**CONNECT** + **SPEAK**) dans ce vocal.");
    }

    // ✅ bot in other voice channel
    if (botVoiceChannel && botVoiceChannel.id !== voiceChannel.id) {
      return ephemeralError(interaction, ":lock:丨𝐋e bot joue **dans un autre salon vocal**.");
    }

    // Si pas de queue -> on lit les musiques stockées
    if (!queue || !queue.songs?.length) {
      const stored = songQueues.get(serverId);
      if (!stored || stored.length === 0) return;

      try {
        EMBED_UPDATE_LOCK = true;
        await playStoredSongs(serverId, voiceChannel, interaction.member, interaction.channel);
      } catch (e) {
        console.error("[MUSIC] Erreur lecture musiques stockées :", e);
      } finally {
        EMBED_UPDATE_LOCK = false;
        await updateMusicEmbed(interaction.channel, serverId).catch(journaliserErreur("musique : mise à jour de l'embed"));
      }
      return;
    }

    // Toggle pause/play : DisTube tient l'état (queue.paused). Son verrou fait attendre une pause cliquée
    // pendant le chargement d'une musique : elle est appliquée dès que la musique est prête.
    try {
      if (queue.paused) await queue.resume();
      else await queue.pause();
    } catch (erreur) {
      // PAUSED / RESUMED : double clic, la lecture est déjà dans l'état demandé.
      if (erreur?.errorCode !== "PAUSED" && erreur?.errorCode !== "RESUMED") {
        console.error("[MUSIC] Erreur toggle play/pause :", erreur);
      }
    }
    await updateMusicEmbed(interaction.channel, serverId);
  }

  async function handleStopMusic(interaction, serverId) {
    await ackSilently(interaction);

    const voiceChannel = interaction.member.voice.channel;
    const botVoiceChannel = interaction.guild.members.me.voice.channel;
    const queue = distube.getQueue(serverId);

    if (!voiceChannel) {
      return ephemeralError(interaction, ":microphone2:丨𝐓u dois être dans un salon vocal pour **arrêter la musique** !");
    }
    if (!botVoiceChannel) return;
    if (botVoiceChannel.id !== voiceChannel.id) {
      return ephemeralError(interaction, ":lock:丨𝐋e bot joue **dans un autre salon vocal**. 𝐕iens dans le même pour **arrêter**.");
    }

    try {
      if (queue) {
        await queue.stop();
        await resetAutoDj(serverId);
        await updateMusicEmbedInitial(interaction.channel, serverId).catch(journaliserErreur("musique : création de l'embed initial"));
        disconnectIfEmpty(queue);
      }
    } catch (error) {
      console.error("[MUSIC] Error stopping music:", error);
      return ephemeralError(interaction, "[MUSIC] :x: 𝐄rreur lors de l'arrêt de la musique.");
    }
  }

  async function handleNextMusic(interaction, serverId) {
    await ackSilently(interaction);

    const voiceChannel = interaction.member.voice.channel;
    const botVoiceChannel = interaction.guild.members.me.voice.channel;
    const queue = distube.getQueue(serverId);

    if (!voiceChannel) return ephemeralError(interaction, ":microphone2:丨𝐓u dois être dans un salon vocal pour **passer la musique** !");
    if (!queue) return ephemeralError(interaction, ":no_entry_sign:丨𝐈l n'y a **aucune musique**.");
    if (!botVoiceChannel || botVoiceChannel.id !== voiceChannel.id) {
      return ephemeralError(interaction, ":lock:丨𝐋e bot joue **dans un autre salon vocal**.");
    }

    try {
      if (queue.songs.length > 1) {
        await updateMusicEmbed(interaction.channel, serverId, { previewIndex: 1 });
        await distube.skip(interaction.guild);
        await updateMusicEmbed(interaction.channel, serverId);
        return;
      }

      if (isAutoOn(serverId)) {
        const base = queue.songs[0] || (queue.previousSongs && queue.previousSongs[queue.previousSongs.length - 1]) || null;
        const next = await pickRelatedTrack(serverId, base);
        if (next) {
          const previewThumb = getSongThumb(next.url);
          await updateMusicEmbed(interaction.channel, serverId, { previewTitle: next.title, previewThumb });
          await distube.play(voiceChannel, versChanson(next.info, interaction.member), { member: interaction.member, textChannel: interaction.channel });
          await distube.skip(interaction.guild);
          await updateMusicEmbed(interaction.channel, serverId);
          return;
        }
      }

      return ephemeralError(interaction, ":no_entry_sign:丨𝐈l n'y a **pas de musique suivante**.");
    } catch (error) {
      console.error("[MUSIC] Error skipping song:", error);
      return ephemeralError(interaction, "[MUSIC] :x: 𝐄rreur lors du passage à la musique suivante.");
    }
  }

  async function handleLyricsMusic(interaction, serverId) {
    if (!interaction.deferred && !interaction.replied) {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { }
    }

    const queue = distube.getQueue(serverId);
    if (!queue || queue.songs.length === 0) {
      try { await interaction.editReply({ content: ":no_entry_sign:丨𝐀ucune musique n'est en cours de lecture." }); } catch { }
      return;
    }

    const currentSong = queue.songs[0];
    const key = songKeyOf(currentSong);
    const cached = lyricsState.get(serverId);

    let lyricsText = null, lyricsTitle = null;

    if (cached && cached.songKey === key && cached.available && cached.text) {
      lyricsText = cached.text;
      lyricsTitle = cached.title || currentSong.name;
    } else {
      const queries = buildLyricsQueries(currentSong);
      const best = await fetchLyricsWithFallbacks(queries);
      if (!best) {
        try { await interaction.editReply({ content: ":x:丨𝐈mpossible de trouver les paroles de cette chanson." }); } catch { }
        return;
      }
      lyricsText = best.text;
      lyricsTitle = best.title;
      lyricsState.set(serverId, { songKey: key, available: true, title: best.title, text: best.text });
    }

    let lyrics = lyricsText || "";
    const cutAtFirstSection = lyrics.replace(/^[\s\S]*?(?=\[(?:verse|chorus|intro|outro|bridge|hook)[^\]]*\])/i, '');
    if (cutAtFirstSection !== lyrics) lyrics = cutAtFirstSection;
    lyrics = lyrics
      .replace(/^\s*\d+\s+contributors.*$/gmi, '')
      .replace(/^\s*translations.*$/gmi, '')
      .replace(/^\s*you might also like.*$/gmi, '')
      .replace(/^\s*\d*\s*embed\s*$/gmi, '')
      .replace(/\r/g, '')
      .replace(/^\s*\[[^\]]*]\s*/gm, "");

    const MAX_PAGE_LEN = 3800;
    const paragraphs = lyrics.split(/\n\s*\n/);
    const pages = [];
    let buf = "";

    for (const p of paragraphs) {
      if ((buf + (buf ? "\n\n" : "") + p).length > MAX_PAGE_LEN) {
        if (buf) pages.push(buf);
        if (p.length > MAX_PAGE_LEN) {
          let chunk = "";
          for (const line of p.split("\n")) {
            if ((chunk + "\n" + line).length > MAX_PAGE_LEN) {
              pages.push(chunk);
              chunk = line;
            } else {
              chunk += (chunk ? "\n" : "") + line;
            }
          }
          if (chunk) pages.push(chunk);
          buf = "";
        } else {
          buf = p;
        }
      } else {
        buf = buf ? (buf + "\n\n" + p) : p;
      }
    }
    if (buf) pages.push(buf);
    if (pages.length === 0) pages.push("…");

    let pageIndex = 0;
    const makeEmbed = (idx) =>
      new EmbedBuilder()
        .setColor("Purple")
        .setTitle(`🎤 Paroles — ${lyricsTitle}`)
        .setDescription(pages[idx])
        .setFooter({ text: `Page ${idx + 1} / ${pages.length} • 𝐂ordialement, l'équipe ${interaction.guild.name}`, iconURL: interaction.guild.iconURL() });

    const makeRow = (idx) => {
      const prev = new ButtonBuilder()
        .setCustomId('LYRICS_PREV')
        .setLabel('◀️ Précédent')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(idx === 0);
      const next = new ButtonBuilder()
        .setCustomId('LYRICS_NEXT')
        .setLabel('Suivant ▶️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(idx >= pages.length - 1);
      return new ActionRowBuilder().addComponents(prev, next);
    };

    try {
      await interaction.editReply({ embeds: [makeEmbed(pageIndex)], components: [makeRow(pageIndex)] });
    } catch { }

    const msg = await interaction.fetchReply().catch(() => null);
    if (!msg) return;

    const collector = msg.createMessageComponentCollector({
      time: 120000,
      filter: (i) => i.user.id === interaction.user.id
    });

    collector.on('collect', async (i) => {
      try {
        if (i.customId === 'LYRICS_PREV') {
          pageIndex = Math.max(0, pageIndex - 1);
          await i.update({ embeds: [makeEmbed(pageIndex)], components: [makeRow(pageIndex)] });
        } else if (i.customId === 'LYRICS_NEXT') {
          pageIndex = Math.min(pages.length - 1, pageIndex + 1);
          await i.update({ embeds: [makeEmbed(pageIndex)], components: [makeRow(pageIndex)] });
        }
      } catch { }
    });

    collector.on('end', async () => {
      try {
        await interaction.editReply({
          components: [new ActionRowBuilder().addComponents(
            ButtonBuilder.from(makeRow(pageIndex).components[0]).setDisabled(true),
            ButtonBuilder.from(makeRow(pageIndex).components[1]).setDisabled(true)
          )]
        }).catch(journaliserErreur("musique : désactivation des boutons"));
      } catch { }
    });
  }

  async function handleAutoDjToggle(interaction, serverId) {
    await ackSilently(interaction);

    const userVC = interaction.member.voice.channel;
    const botVC = interaction.guild.members.me.voice.channel;
    if (botVC && userVC && botVC.id !== userVC.id) {
      return ephemeralError(interaction, ":lock:丨𝐕iens dans le même salon vocal que le bot pour changer le **mode Auto**.");
    }

    const newVal = !isAutoOn(serverId);
    setAuto(serverId, newVal);
    await enregistrerAutoDj(serverId, newVal).catch((erreur) => console.error("[MUSIC] Mode AutoDJ non enregistré :", erreur));
    await updateMusicEmbed(interaction.channel, serverId);
  }

  // Message bref dans le salon, effacé après quelques secondes.
  async function notifierSalon(channel, description, couleur = "Purple") {
    await channel.send({ embeds: [new EmbedBuilder().setColor(couleur).setDescription(description)] })
      .then((msg) => setTimeout(() => msg.delete().catch(journaliserErreur("musique : suppression du message temporaire")), DELAI_MESSAGE_MS))
      .catch(journaliserErreur("musique : envoi du message temporaire"));
  }

  // Une playlist n'est pas lue : elle peut compter des centaines de titres.
  const estPlaylist = (url) => /[?&]list=|\/playlist\b|\/sets\//i.test(url) && !/[?&]v=/i.test(url);

  // Renvoie { info } quand une musique est trouvée, sinon { avis } : le message à afficher dans le salon.
  async function trouverMusique(texte) {
    if (LIEN_WEB.test(texte)) {
      if (estPlaylist(texte)) {
        return { avis: ":x:丨𝐋es playlists ne sont pas encore prises en charge. 𝐄nvoie plutôt le **lien** ou le **nom** d'une musique." };
      }
      try {
        return { info: await lireLien(texte) };
      } catch (erreur) {
        console.warn(`[MUSIC] Lien illisible : ${erreur.message.split("\n")[0]}`);
        return { avis: ":x:丨𝐂e lien n'a pas pu être lu. 𝐄nvoie plutôt le **nom** de la musique." };
      }
    }

    let resultats;
    try {
      resultats = await rechercher(texte, { secours: true });
    } catch (erreur) {
      console.error(`[MUSIC] Recherche indisponible : ${erreur.message.split("\n")[0]}`);
      // La cause est montrée quand elle est connue : « réessayer » ne sert à rien si YouTube refuse le serveur.
      const cause = raisonIndisponible(erreur) ?? "𝐑éessaie dans quelques instants.";
      return { avis: `:x:丨𝐋a recherche est **indisponible** pour le moment. ${cause}` };
    }
    const meilleur = meilleurResultat(resultats);
    if (!meilleur) return { avis: `丨𝐀ucun résultat trouvé pour « ${texte.slice(0, 80)} ».` };
    return { info: meilleur };
  }

  // Musique en attente : titre et durée pour l'embed, informations pour la lire plus tard.
  function versStockee(info, addedBy) {
    return {
      title: nettoyerTitre(info.title || 'Musique sans titre'),
      duration: `\`${formatDuration(info.duration)}\``,
      url: info.webpage_url,
      info,
      addedBy,
    };
  }

  bot.on('messageCreate', async message => {
    if (message.author.bot) return;
    if (message.channel.id !== SALON_MUSIQUE_ID) return;

    const texte = message.content.trim();
    if (!texte) {
      await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
      return;
    }

    try {
      const trouve = await trouverMusique(texte);
      if (!trouve.info) {
        await notifierSalon(message.channel, trouve.avis);
        await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
        return;
      }

      const voiceChannel = message.member.voice.channel;
      const queue = distube.getQueue(message.guild.id);
      const botVoiceChannel = message.guild.members.me.voice.channel;

      // File en cours dans un autre salon vocal : la demande n'est pas acceptée (le message est effacé après 5 s).
      if (queue && (!botVoiceChannel || !voiceChannel || botVoiceChannel.id !== voiceChannel.id)) {
        await message.react('🔒').catch(journaliserErreur("musique : réaction de verrouillage"));
        setTimeout(() => message.delete().catch(journaliserErreur("musique : suppression du message verrouillé")), DELAI_MESSAGE_MS);
        return;
      }

      if (queue) {
        // Une file tourne déjà dans ce salon (vérifié plus haut) : la musique la rejoint.
        await distube.play(voiceChannel, versChanson(trouve.info, message.member), {
          member: message.member,
          textChannel: message.channel,
        });
      } else {
        // Pas de file : la musique attend dans l'embed. Le bot ne rejoint aucun salon, c'est ▶️ qui lance la lecture.
        await storeSongForLaterPlayback(versStockee(trouve.info, message.author.id), message.guild.id, message.channel);
      }

      await updateMusicEmbed(message.channel, message.guild.id);
    } catch (error) {
      console.error(`[MUSIC] Erreur lors de l'ajout de la musique : ${error.message}`);
      await notifierSalon(message.channel, ":x:丨𝐔n problème est survenu lors de l'ajout de la musique. 𝐎n regarde ça !", "Red");
    }

    await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
  });

  const songQueues = new Map();

  async function storeSongForLaterPlayback(song, guildId, textChannel) {
    if (!songQueues.has(guildId)) songQueues.set(guildId, []);
    songQueues.get(guildId).push(song);
    await updateMusicEmbed(textChannel, guildId);
  }

  // Emplacement de l'embed par serveur, gardé en mémoire : évite une lecture MongoDB à chaque mise à jour.
  // Le schéma (models/music.js) et Events/ready.js repèrent le serveur par « serverId ».
  const entreesEmbed = new Map();
  // Mises à jour de l'embed, une à la fois par serveur : deux événements simultanés ne postent pas deux embeds.
  const fileEmbed = new Map();

  async function lireEntreeEmbed(guildId) {
    if (!entreesEmbed.has(guildId)) {
      const doc = await Music.findOne({ serverId: guildId });
      entreesEmbed.set(guildId, doc ? { channelId: doc.channelId, messageId: doc.messageId } : null);
    }
    return entreesEmbed.get(guildId);
  }

  // Met à jour l'embed du serveur. S'il a été supprimé à la main, il est reposté au lieu de disparaître.
  function publierEmbed(channel, guildId, contenu) {
    const tache = (fileEmbed.get(guildId) ?? Promise.resolve()).then(() => publierEmbedSansFile(channel, guildId, contenu));
    fileEmbed.set(guildId, tache.catch(() => { })); // Chaîne de file : garde la file vivante ; l'erreur reste à celui qui attend le résultat.
    return tache;
  }

  async function publierEmbedSansFile(channel, guildId, contenu) {
    const entree = await lireEntreeEmbed(guildId);
    if (entree && entree.channelId && entree.messageId) {
      const salon = entree.channelId === channel.id
        ? channel
        : await channel.guild.channels.fetch(entree.channelId).catch(() => null);
      const message = salon ? await salon.messages.fetch(entree.messageId).catch(() => null) : null;
      if (message) {
        await message.edit(contenu).catch(journaliserErreur("musique : modification du message"));
        return;
      }
    }

    const message = await channel.send(contenu).catch(() => null);
    if (!message) return;
    await Music.findOneAndUpdate(
      { serverId: guildId },
      { serverId: guildId, channelId: channel.id, messageId: message.id },
      { upsert: true }
    );
    entreesEmbed.set(guildId, { channelId: channel.id, messageId: message.id });
  }

  const MAX_PLAYLIST_SIZE = 50;
  const MAX_CHAR_LIMIT = 5000;

  async function updateMusicEmbed(channel, guildId, opts = {}) {
    try {
      let guild = channel.guild || await bot.guilds.fetch(guildId);
      if (!guild) throw new Error(`[MUSIC] Impossible de récupérer la guilde : ${guildId}`);

      const queue = distube.getQueue(guildId);
      let playlistText = "";
      let characterCount = 0;
      let songCount = 0;

      const previewIndex = Number.isInteger(opts.previewIndex) ? opts.previewIndex : null;
      const previewTitle = typeof opts.previewTitle === 'string' ? opts.previewTitle : null;

      const hasQueue = !!(queue && Array.isArray(queue.songs) && queue.songs.length > 0);
      const hasTemp = songQueues.has(guildId) && songQueues.get(guildId).length > 0;

      if (hasQueue) {
        if (previewIndex !== null && queue.songs[previewIndex]) {
          for (let i = previewIndex; i < queue.songs.length; i++) {
            const s = queue.songs[i];
            const line = `${(i - previewIndex) + 1}丨${s.name} - \`${s.formattedDuration}\``;
            if (characterCount + line.length > MAX_CHAR_LIMIT || songCount >= MAX_PLAYLIST_SIZE) break;
            playlistText += (songCount === 0 ? `**${line}**\n` : `${line}\n`);
            characterCount += line.length;
            songCount++;
          }
        }
        else if (previewTitle) {
          const head = `1丨${previewTitle} - \`…\``;
          playlistText += `**${head}**\n`;
          characterCount += head.length;
          songCount++;
        }
        else {
          for (const [index, song] of queue.songs.entries()) {
            const isPaused = queue.paused && index === 0;
            const songText = `${index + 1}丨${song.name} - \`${isPaused ? pauseIcon : song.formattedDuration}\``;
            if (characterCount + songText.length > MAX_CHAR_LIMIT || songCount >= MAX_PLAYLIST_SIZE) break;
            playlistText += (index === 0 ? `**${songText}**\n` : `${songText}\n`);
            characterCount += songText.length;
            songCount++;
          }
        }
      } else if (hasTemp) {
        const tempQueue = songQueues.get(guildId);
        for (const [index, song] of tempQueue.entries()) {
          const songText = `${index + 1}丨${song.title} - ${song.duration}`;
          if (characterCount + songText.length > MAX_CHAR_LIMIT || songCount >= MAX_PLAYLIST_SIZE) break;

          playlistText += (index === 0 ? `**${songText}**\n` : `${songText}\n`);
          characterCount += songText.length;
          songCount++;
        }
      } else {
        playlistText = "**丨𝐋a playlist est vide pour le moment丨**\n\n**Écrit** dans le chat le nom de ta __musique préférée__ pour l'ajouter dans la playlist.\n𝐔ne fois la playlist crée, n'oublie pas d'être dans le même salon que le BOT pour intéragir avec les différents boutons. (:";
      }

      const guildName = guild.name;
      const guildIcon = guild.iconURL() ?? null;

      let thumb = DEFAULT_THUMB;
      if (hasQueue) {
        if (previewIndex !== null && queue.songs[previewIndex]) {
          thumb = getSongThumb(queue.songs[previewIndex]);
        } else if (previewTitle && opts.previewThumb) {
          thumb = opts.previewThumb;
        } else {
          thumb = getSongThumb(queue.songs[0]);
        }
      }

      const newEmbed = new EmbedBuilder()
        .setColor("Purple")
        .setTitle("――――――――∈ `MUSIQUES` ∋――――――――")
        .setThumbnail(thumb)
        .setDescription(playlistText + (hasQueue ? `\n\n> 🔁 𝐌ode 𝐀utoDJ : **${isAutoOn(guildId) ? "Activé" : "Désactivé"}**` : ""))
        .setFooter({ text: `𝐂ordialement, l'équipe ${guildName}`, iconURL: guildIcon });

      let components = [];

      if (hasQueue) {
        const isPlaying = !!(queue.playing && !queue.paused);
        const current = queue.songs[0];
        const key = songKeyOf(current);
        const lstate = lyricsState.get(guildId);
        const lyricsOk = !!(lstate && lstate.songKey === key && lstate.available === true);

        const rowMain = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('PLAY_PAUSE_TOGGLE')
            .setLabel(isPlaying ? '⏸️' : '▶️')
            .setStyle(isPlaying ? ButtonStyle.Secondary : ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId('NEXT_MUSIC')
            .setLabel('⏭️')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(false),
          new ButtonBuilder()
            .setCustomId('STOP_MUSIC')
            .setLabel('⏹️')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('AUTODJ_TOGGLE')
            .setLabel('🔁')
            .setStyle(isAutoOn(guildId) ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('LYRICS_MUSIC')
            .setLabel('📜')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!lyricsOk)
        );

        components = [rowMain];
      } else {
        const rowPlayOnly = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('PLAY_PAUSE_TOGGLE').setLabel('▶️').setStyle(ButtonStyle.Success)
        );
        components = [rowPlayOnly];
      }

      await publierEmbed(channel, guildId, { embeds: [newEmbed], components });
    } catch (error) {
      console.error("[MUSIC] Erreur lors de la mise à jour de l'embed :", error.message);
    }
  }

  // =======================
  // ✅ FIX DISCONNECT
  // =======================
  async function disconnectIfEmpty(queue) {
    try {
      const serverId = queue.textChannel.guild.id;
      distube.voices.leave(serverId);

      await updateMusicEmbedInitial(queue.textChannel, serverId);
    } catch (error) {
      console.error("[MUSIC] Erreur dans disconnectIfEmpty :", error.message);
    }
  }

  async function updateMusicEmbedInitial(channel, serverId) {
    try {
      let guild = channel.guild || await bot.guilds.fetch(serverId);
      if (!guild) throw new Error(`[MUSIC] Impossible de récupérer la guilde : ${serverId}`);

      const guildName = guild.name;
      const guildIcon = guild.iconURL() ?? null;

      const initialEmbed = new EmbedBuilder()
        .setColor("Purple")
        .setTitle("――――――――∈ `MUSIQUES` ∋――――――――")
        .setThumbnail(DEFAULT_THUMB)
        .setDescription("**丨𝐋a playlist est vide pour le moment**\n\n**Écrit** dans le chat le nom de ta __musique préférée__ pour l'ajouter dans la playlist.\n𝐔ne fois la playlist crée, n'oublie pas d'être dans le même salon que le BOT pour intéragir avec les différents boutons. (:")
        .setFooter({
          text: `𝐂ordialement, l'équipe ${guildName}`,
          iconURL: guildIcon,
        });

      const rowPlayOnly = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('PLAY_PAUSE_TOGGLE').setLabel('▶️').setStyle(ButtonStyle.Success)
      );

      await publierEmbed(channel, serverId, { embeds: [initialEmbed], components: [rowPlayOnly] });
    } catch (error) {
      console.error("[MUSIC] Erreur lors de la remise à zéro de l'embed :", error.message);
    }
  }

  // =======================
  // ✅ FIX STORED SONGS JOIN
  // =======================
  async function playStoredSongs(guildId, voiceChannel, member, textChannel) {
  const stored = songQueues.get(guildId);
  if (!stored || stored.length === 0) return;

  try {
    let q = null;

    // ✅ On essaie chaque chanson jusqu'à ce qu'une fonctionne
    while (stored.length > 0 && !q) {
      const first = stored.shift();
      try {
        await distube.play(voiceChannel, versChanson(first.info, member), { member, textChannel });

        for (let i = 0; i < 40; i++) {
          q = distube.getQueue(guildId);
          if (q && q.songs?.length && distube.voices.get(guildId)?.connection) break;
          await new Promise(r => setTimeout(r, 500));
        }

        if (!q) {
          console.error(`[MUSIC] Queue non créée pour "${first.title}" -> on essaie la suivante`);
        }
      } catch (error) {
        console.error(`[MUSIC] Erreur lecture "${first.title}":`, error?.message);
        q = null; // on retente avec la chanson suivante
      }
    }

    if (!q) {
      console.error("[MUSIC] Aucune chanson de la file n'a pu être lancée");
      return;
    }

    // Les suivantes rejoignent la file du salon où la première vient de démarrer.
    for (const song of stored) {
      if (!distube.getQueue(guildId)) break; // arrêtée entre-temps (stop ou déconnexion)
      try {
        await distube.play(voiceChannel, versChanson(song.info, member), { member, textChannel });
      } catch (error) {
        console.warn(`[MUSIC] Skip "${song.title}":`, error?.message);
      }
    }
  } finally {
    songQueues.delete(guildId);
  }
}

  bot.on('voiceStateUpdate', async (oldState, newState) => {
    try {
      if (!newState.channelId && oldState.channelId) {
        const userId = oldState.member.id;
        const guildId = oldState.guild.id;
        await purgeLeaverSongs(guildId, userId);
      }
    } catch (e) {
      console.error("[MUSIC] voiceStateUpdate purge error:", e?.message);
    }
  });
};
