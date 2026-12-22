const { journaliserErreur } = require("./utils/erreurs");
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const Music = require("./models/music");
const { extracteurYtDlp } = require("./utils/distube");
const { rechercher, meilleurResultat, lireLien, raisonIndisponible } = require("./utils/recherche");
const { LIEN_WEB, nettoyerTitre, DEFAULT_THUMB, getSongThumb, canonicalSongId, looksLikeOfficialMusic, seriesKey, tooSimilarTitle, contientLaChanson, nomArtiste, parseArtistAndTitle, estPlaylist } = require("./utils/musique/titres");
const { versInfoFavori, melangerListe, lireCommandePlaylist, basculerFavori } = require("./utils/musique/favoris");
const Favori = require("./models/musiqueFavori");
const { construireEmbedBase, ligneBaseLecture } = require("./utils/musique/embedBase");
const { ouvrirPanneauFavoris, traiterInteractionPanneau } = require("./utils/musique/panneauFavoris");
const { lireSalonMusique, enregistrerInstallationEmbed } = require("./utils/musique/salonMusique");

// Le salon des demandes de musique se règle par serveur, dans /setconfig (section Musique) : voir utils/musique/salonMusique.js.
const DELAI_MESSAGE_MS = 5000;
// Annonces de départ du bot (fin de l'AutoDJ, plus personne dans le salon vocal) : elles restent ce délai dans le salon,
// le temps d'être lues, puis disparaissent.
const DELAI_ANNONCE_DEPART_MS = 20000;
// Le bot resté seul dans son salon vocal arrête la musique et part au bout de ce délai, si personne ne revient.
const DELAI_SEUL_MINUTES = 2;
const DELAI_SEUL_MS = DELAI_SEUL_MINUTES * 60 * 1000;
// Nombre maximal de musiques gardées dans l'historique AutoDJ d'un serveur (les plus anciennes sont oubliées).
const HISTORIQUE_AUTODJ_MAX = 200;
// Nombre maximal de favoris lancés par « -playlist » : au-delà, le salon est prévenu.
const MAX_FAVORIS_LANCES = 200;
// Deux titres qui se recouvrent à ce point désignent la même chanson (variante, remix, autre clip). Plus bas que cela,
// ce sont deux chansons d'un même artiste, qui partagent souvent quelques mots (« Chanson Une » et « Chanson Deux »).
const SEUIL_MEME_CHANSON = 0.75;

// Musique créée à partir d'informations déjà connues : DisTube ne relance pas yt-dlp pour la lire.
const versChanson = (info, membre) => extracteurYtDlp.creerChanson(info, { member: membre });

// `distube` est créé dans index.js : une seule instance DisTube pour tout le bot.
module.exports = (bot, distube) => {
  let EMBED_UPDATE_LOCK = false;

  const autoDjEnabled = new Map();
  const autoDjHistory = new Map();
  const autoDjTitres = new Map();
  const lastPlayedSong = new Map();
  // Compte à rebours avant le départ, par serveur, quand le bot est seul dans son salon vocal.
  const minuteursSeul = new Map();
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

  // Chaque musique jouée est retenue par identifiant et par titre : une même chanson revient souvent sous un autre clip.
  function rememberPlay(gid, song) {
    const id = canonicalSongId(song);
    if (id) {
      if (!autoDjHistory.has(gid)) autoDjHistory.set(gid, new Set());
      const historique = autoDjHistory.get(gid);
      historique.add(String(id));
      // Un Set garde l'ordre d'arrivée : on oublie la plus ancienne quand il devient trop grand.
      if (historique.size > HISTORIQUE_AUTODJ_MAX) historique.delete(historique.values().next().value);
    }
    // Le titre seul, sans l'artiste, est retenu aussi : la même chanson sous un autre artiste reste reconnue.
    const { titleFromTitle } = parseArtistAndTitle(song);
    const titres = [song?.name || song?.title || "", titleFromTitle || ""].filter(Boolean);
    if (titres.length === 0) return;
    if (!autoDjTitres.has(gid)) autoDjTitres.set(gid, []);
    const memoire = autoDjTitres.get(gid);
    for (const titre of titres) {
      memoire.push(titre);
      if (memoire.length > HISTORIQUE_AUTODJ_MAX) memoire.shift();
    }
  }

  // Le thème vient de l'artiste et de la chaîne qui publie : leurs autres vidéos sont du même genre.
  // La recherche ne vise le titre que sans artiste ni chaîne : le titre seul ne ramène que des variantes de la même
  // chanson et des chansons qui en parlent (« tout ce qui tourne autour de la danse des canards »).
  // Deux niveaux : une autre chanson, clip officiel de préférence (lancée tout de suite), puis une autre chanson avec une
  // étiquette douteuse (cover, lyrics...). Si rien ne reste, le salon est prévenu et le bot quitte.
  // Jamais proposés : lives, Shorts, mix trop longs, même vidéo, et toute musique déjà jouée dans le salon (même titre,
  // titre seul sans l'artiste, variante, remix ou autre clip).
  async function pickRelatedTrack(guildId, currentSong) {
    try {
      if (!currentSong) return null;

      const { cleanedTitle, artistFromTitle, titleFromTitle, uploader } = parseArtistAndTitle(currentSong);
      const artiste = nomArtiste(artistFromTitle || uploader);
      const chaine = nomArtiste(uploader);
      const queries = [];
      if (artiste) queries.push(artiste);
      if (chaine && chaine.toLowerCase() !== (artiste ?? "").toLowerCase()) queries.push(chaine);
      // Le titre ne sert de recherche que sans artiste ni chaîne.
      if (queries.length === 0) queries.push(cleanedTitle);

      const seen = autoDjHistory.get(guildId) || new Set();
      const currentId = canonicalSongId(currentSong);
      const currentTitle = currentSong?.name || currentSong?.title || "";
      const queue = distube.getQueue(guildId);
      const recent = (queue?.previousSongs || []).slice(-4).map(s => s?.name || s?.title || "");
      // Le titre seul, sans l'artiste, compte aussi : « La danse des canards (Version longue) » est la même chanson que
      // « la danse des canards - Léman ».
      const dejaEntendues = [currentTitle, titleFromTitle, ...recent, ...(autoDjTitres.get(guildId) || [])].filter(Boolean);
      const dejaJouee = (titre) => {
        const cle = seriesKey(titre);
        return dejaEntendues.some((t) => (cle !== "" && seriesKey(t) === cle)
          || tooSimilarTitle(titre, t, SEUIL_MEME_CHANSON)
          || contientLaChanson(titre, t));
      };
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
          if (dejaJouee(titre)) continue;
          if (looksLikeOfficialMusic(titre)) return candidat(v);
          trouvees.push(v);
        }
      }

      return trouvees[0] ? candidat(trouvees[0]) : null;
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
        await annoncerDansSalon(salon, ":repeat:丨𝐋'AutoDJ n'a **trouvé aucune musique** à enchaîner. Je quitte le salon vocal.", DELAI_ANNONCE_DEPART_MS);
        return false;
      }

      const guild = await bot.guilds.fetch(guildId).catch(() => null);
      const vc = guild?.members?.me?.voice?.channel;
      if (!vc) return false;

      await distube.play(vc, versChanson(next.info, guild.members.me), { member: guild.members.me, textChannel: salon });
      return true;
    } catch (e) {
      console.error("[MUSIC] AutoDJ error:", e?.message);
      await annoncerDansSalon(salon, ":x:丨𝐋a musique suivante n'a **pas pu démarrer**. Je quitte le salon vocal.", DELAI_ANNONCE_DEPART_MS);
      return false;
    }
  }

  // Annonce dans le salon. Avec `disparaitApres` (en ms), le message se supprime tout seul.
  function annoncerDansSalon(salon, description, disparaitApres = null) {
    if (typeof salon?.send !== "function") return Promise.resolve(null);
    return salon.send({ embeds: [new EmbedBuilder().setColor("Orange").setDescription(description)] })
      .then((message) => {
        if (disparaitApres) {
          setTimeout(() => message.delete().catch(journaliserErreur("musique : suppression de l'annonce")), disparaitApres);
        }
        return message;
      })
      .catch(() => null);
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

  async function resetAutoDj(gid) {
    try {
      setAuto(gid, false);
      autoDjHistory.delete(gid);
      autoDjTitres.delete(gid);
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
      verifierPresenceSalon(queue.textChannel.guild);

      if (!EMBED_UPDATE_LOCK) {
        await updateMusicEmbed(queue.textChannel, queue.textChannel.guild.id);
      }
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
    // Panneau « -playlist setting » : boutons et menu, réservés à la personne qui l'a ouvert.
    if (typeof interaction.customId === 'string' && interaction.customId.startsWith('FAVORIS_')) {
      await traiterInteractionPanneau(interaction, Favori).catch(journaliserErreur("musique : panneau des favoris"));
      return;
    }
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
        case 'FAVORI_MUSIC':
          await handleFavoriToggle(interaction, serverId);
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

  // ❤️ : la musique en cours rejoint (ou quitte) les favoris de la personne qui clique. La réponse ne la concerne qu'elle.
  async function handleFavoriToggle(interaction, serverId) {
    if (!interaction.deferred && !interaction.replied) {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { }
    }

    const chanson = distube.getQueue(serverId)?.songs?.[0];
    if (!chanson) {
      return interaction.editReply({ content: ":no_entry_sign:丨𝐀ucune musique n'est en cours de lecture." })
        .catch(journaliserErreur("musique : réponse du favori"));
    }

    try {
      const resultat = await basculerFavori(Favori, serverId, interaction.user.id, chanson);
      const texte = resultat === "ajoute"
        ? `❤️丨𝐌usique ajoutée à tes favoris : **${chanson.name}**. Tape \`-playlist\` dans ce salon pour ajouter tous tes favoris à la file, ou \`-playlist setting\` pour les gérer.`
        : `💔丨𝐌usique retirée de tes favoris : **${chanson.name}**.`;
      await interaction.editReply({ content: texte }).catch(journaliserErreur("musique : réponse du favori"));
    } catch (erreur) {
      console.error(`[MUSIC] Favori non enregistré : ${erreur.message}`);
      await interaction.editReply({ content: ":x:丨𝐋e favori n'a **pas pu être enregistré**. Réessaie dans un instant." })
        .catch(journaliserErreur("musique : réponse du favori"));
    }
  }

  // « -playlist » dans le salon musique : range les favoris de l'auteur dans la file (« melange » : ordre aléatoire).
  // Comme une musique tapée, le bot ne rejoint aucun salon : c'est ▶️ qui le fait venir et lance la lecture.
  // Une file dans un autre salon vocal refuse la demande (🔒), comme pour une musique.
  async function traiterPlaylistFavoris(message, { melange, invalide }) {
    const voiceChannel = message.member.voice.channel;
    const botVoiceChannel = message.guild.members.me.voice.channel;
    const queue = distube.getQueue(message.guild.id);

    if (invalide) {
      await notifierSalon(message.channel, ":x:丨𝐎ptions possibles : `-playlist` ou `-playlist melange`.");
    } else if (queue && (!botVoiceChannel || !voiceChannel || botVoiceChannel.id !== voiceChannel.id)) {
      await message.react('🔒').catch(journaliserErreur("musique : réaction de verrouillage"));
      setTimeout(() => message.delete().catch(journaliserErreur("musique : suppression du message verrouillé")), DELAI_MESSAGE_MS);
      return;
    } else {
      try {
        await ajouterFavoris(message, voiceChannel, melange);
      } catch (erreur) {
        console.error(`[MUSIC] Erreur lors de l'ajout des favoris : ${erreur.message}`);
        await notifierSalon(message.channel, ":x:丨𝐔n problème est survenu lors de l'ajout de tes favoris. 𝐎n regarde ça !", "Red");
      }
    }

    await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
  }

  // Les favoris suivent le chemin d'une musique tapée : sans lecture en cours, ils attendent dans l'embed (▶️ lance la lecture) ;
  // avec une file dans ce salon, ils s'ajoutent à la suite.
  async function ajouterFavoris(message, voiceChannel, melange) {
    const serveurId = message.guild.id;
    const favoris = await Favori.find({ serverId: serveurId, userId: message.author.id }).sort({ addedAt: 1 }).lean();
    if (favoris.length === 0) {
      return notifierSalon(message.channel, "ℹ️丨𝐓u n'as **encore aucune musique** en favori sur ce serveur. 𝐂lique sur ❤️ sous une musique pour l'ajouter.");
    }

    const ordre = melange ? melangerListe(favoris) : favoris;
    const ajoutees = ordre.slice(0, MAX_FAVORIS_LANCES);
    const etaitEnCours = !!distube.getQueue(serveurId);

    if (etaitEnCours) {
      // Une file tourne déjà dans ce salon (vérifié avant) : les favoris la rejoignent. Le verrou évite une mise à jour de l'embed par musique.
      EMBED_UPDATE_LOCK = true;
      try {
        for (const favori of ajoutees) {
          try {
            await distube.play(voiceChannel, versChanson(versInfoFavori(favori), message.member), {
              member: message.member,
              textChannel: message.channel,
            });
          } catch (erreur) {
            console.warn(`[MUSIC] Favori ignoré "${favori.title}" : ${erreur?.message}`);
          }
        }
      } finally {
        EMBED_UPDATE_LOCK = false;
      }
      await updateMusicEmbed(message.channel, serveurId).catch(journaliserErreur("musique : mise à jour de l'embed"));
    } else {
      // Pas de file : les favoris attendent dans l'embed. Le bot ne rejoint aucun salon, c'est ▶️ qui lance la lecture.
      await storeSongsForLaterPlayback(ajoutees.map((favori) => versStockee(versInfoFavori(favori), message.author.id)), serveurId, message.channel);
    }

    const suite = etaitEnCours ? "" : " Appuie sur ▶️ pour lancer la lecture.";
    const lignes = [`❤️丨**${ajoutees.length}** musique(s) de tes favoris ajoutée(s) à la file${melange ? " dans un **ordre mélangé**" : ""}.${suite}`];
    if (favoris.length > MAX_FAVORIS_LANCES) {
      lignes.push(`⚠️丨Seules les **${MAX_FAVORIS_LANCES}** premières sont prises en compte (tu en as **${favoris.length}**).`);
    }
    await notifierSalon(message.channel, lignes.join("\n"));
  }

  bot.on('messageCreate', async message => {
    if (message.author.bot || !message.guild) return;
    if (message.channel.id !== await lireSalonMusique(message.guild.id)) return;

    const texte = message.content.trim();
    if (!texte) {
      await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
      return;
    }

    // « -playlist » : les favoris de l'auteur, pas une recherche.
    const commandePlaylist = lireCommandePlaylist(texte);
    if (commandePlaylist) {
      if (commandePlaylist.reglages) {
        // « -playlist setting » : le panneau part en message privé à son auteur, pour que lui seul le voie.
        // Une commande écrite ne peut pas faire de message éphémère : seul un message privé reste visible d'une personne.
        // Il ne touche ni à la file ni au vocal.
        const envoye = await ouvrirPanneauFavoris(message.author, Favori, message.guild.id, message.author.id, message.guild.name)
          .then(() => true)
          .catch(() => false);
        await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
        if (!envoye) {
          await notifierSalon(message.channel, ":x:丨𝐉e n'ai pas pu t'écrire en privé. Autorise les **messages privés** des membres de ce serveur, puis retape `-playlist setting`.");
        }
        return;
      }
      await traiterPlaylistFavoris(message, commandePlaylist);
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
        await storeSongsForLaterPlayback([versStockee(trouve.info, message.author.id)], message.guild.id, message.channel);
      }

      await updateMusicEmbed(message.channel, message.guild.id);
    } catch (error) {
      console.error(`[MUSIC] Erreur lors de l'ajout de la musique : ${error.message}`);
      await notifierSalon(message.channel, ":x:丨𝐔n problème est survenu lors de l'ajout de la musique. 𝐎n regarde ça !", "Red");
    }

    await message.delete().catch(journaliserErreur("musique : suppression de la commande"));
  });

  const songQueues = new Map();

  // Les musiques attendent dans la file (▶️ les lance) : une seule mise à jour de l'embed, même pour plusieurs musiques.
  async function storeSongsForLaterPlayback(songs, guildId, textChannel) {
    if (!songQueues.has(guildId)) songQueues.set(guildId, []);
    songQueues.get(guildId).push(...songs);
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

  // « Envoyer » de /setconfig : l'embed de base est posté dans le salon de musique choisi. Vrai si c'est fait.
  enregistrerInstallationEmbed(async (salon) => {
    await publierEmbed(salon, salon.guild.id, { embeds: [construireEmbedBase(salon.guild)], components: [ligneBaseLecture()] });
    return entreesEmbed.get(salon.guild.id)?.channelId === salon.id;
  });

  async function publierEmbedSansFile(channel, guildId, contenu) {
    const entree = await lireEntreeEmbed(guildId);
    if (entree && entree.channelId && entree.messageId) {
      const salon = entree.channelId === channel.id
        ? channel
        : await channel.guild.channels.fetch(entree.channelId).catch(() => null);
      const message = salon ? await salon.messages.fetch(entree.messageId).catch(() => null) : null;
      // Même salon : l'embed est mis à jour. Autre salon (salon de musique changé dans /setconfig) : l'ancien est retiré, un nouveau part ici.
      if (message && entree.channelId === channel.id) {
        await message.edit(contenu).catch(journaliserErreur("musique : modification du message"));
        return;
      }
      if (message?.deletable) await message.delete().catch(journaliserErreur("musique : suppression de l'ancien embed"));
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

      // Rien en file ni en attente : l'embed de base, le même qu'au démarrage et après l'arrêt.
      if (!hasQueue && !hasTemp) {
        await publierEmbed(channel, guildId, { embeds: [construireEmbedBase(guild)], components: [ligneBaseLecture()] });
        return;
      }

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
            .setCustomId('FAVORI_MUSIC')
            .setLabel('❤️')
            .setStyle(ButtonStyle.Secondary)
        );

        components = [rowMain];
      } else {
        components = [ligneBaseLecture()];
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
      annulerMinuteurSeul(serverId);
      distube.voices.leave(serverId);

      await updateMusicEmbedInitial(queue.textChannel, serverId);
    } catch (error) {
      console.error("[MUSIC] Erreur dans disconnectIfEmpty :", error.message);
    }
  }

  // ===== Bot seul dans son salon vocal =====
  // Dès qu'il n'y a plus de personne (hors bots) dans le salon du bot, un compte à rebours démarre. Une personne qui revient
  // l'annule. Si le bot reste seul DELAI_SEUL_MINUTES minutes, il arrête la musique, éteint l'AutoDJ et quitte le salon.
  function humainsDans(salonVocal) {
    const membres = salonVocal?.members;
    // Liste des membres inconnue : on ne décide de rien.
    if (typeof membres?.values !== "function") return null;
    return [...membres.values()].filter((membre) => !membre.user?.bot).length;
  }

  function annulerMinuteurSeul(guildId) {
    const minuterie = minuteursSeul.get(guildId);
    if (!minuterie) return;
    clearTimeout(minuterie);
    minuteursSeul.delete(guildId);
  }

  function verifierPresenceSalon(guild) {
    const guildId = guild?.id;
    if (!guildId) return;
    const salonVocal = guild.members?.me?.voice?.channel;
    if (!salonVocal) {
      annulerMinuteurSeul(guildId);
      return;
    }
    const humains = humainsDans(salonVocal);
    if (humains === null) return;
    if (humains > 0) {
      annulerMinuteurSeul(guildId);
      return;
    }
    // Un compte à rebours déjà lancé ne repart pas de zéro.
    if (minuteursSeul.has(guildId)) return;
    minuteursSeul.set(guildId, setTimeout(() => {
      minuteursSeul.delete(guildId);
      quitterSiToujoursSeul(guild);
    }, DELAI_SEUL_MS));
  }

  // Au bout du délai : si personne n'est revenu, la musique s'arrête et le bot quitte le salon vocal.
  async function quitterSiToujoursSeul(guild) {
    try {
      const guildId = guild.id;
      const salonVocal = guild.members?.me?.voice?.channel;
      if (!salonVocal || humainsDans(salonVocal) !== 0) return;

      const queue = distube.getQueue(guildId);
      if (!queue) {
        await resetAutoDj(guildId);
        distube.voices.leave(guildId);
        return;
      }
      await annoncerDansSalon(queue.textChannel, `ℹ️丨𝐏lus personne dans le salon vocal depuis **${DELAI_SEUL_MINUTES} minutes**. J'arrête la musique et je quitte le salon vocal.`, DELAI_ANNONCE_DEPART_MS);
      await queue.stop();
      await resetAutoDj(guildId);
      disconnectIfEmpty(queue);
    } catch (error) {
      console.error("[MUSIC] Départ du bot resté seul :", error?.message);
    }
  }

  async function updateMusicEmbedInitial(channel, serverId) {
    try {
      let guild = channel.guild || await bot.guilds.fetch(serverId);
      if (!guild) throw new Error(`[MUSIC] Impossible de récupérer la guilde : ${serverId}`);

      // Même embed de base que le démarrage et que la playlist vide (utils/musique/embedBase.js).
      await publierEmbed(channel, serverId, { embeds: [construireEmbedBase(guild)], components: [ligneBaseLecture()] });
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
    // Une personne entre, sort ou change de salon : le bot regarde s'il reste seul dans le sien.
    verifierPresenceSalon(newState.guild);
  });
};
