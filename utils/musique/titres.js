// Titres, liens et miniatures des musiques : nettoyage du titre, reconnaissance des doublons, clé d'un morceau.
// Fonctions sans état, déplacées telles quelles depuis music.js : elles ne lisent ni la file ni le salon.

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

function songKeyOf(song) {
  return canonicalSongId(song) || normalizeTitle(song?.name || song?.title || "");
}

const estPlaylist = (url) => /[?&]list=|\/playlist\b|\/sets\//i.test(url) && !/[?&]v=/i.test(url);

// Titre sans le bruit d'un clip (parenthèses, crochets, « official », « lyrics »…), pour y lire « Artiste - Titre ».
function normalizeTitleForSearch(titre) {
  return String(titre || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\b(official|video|4k|hd|lyrics?|ft\.?|feat\.?|remaster(?:ed)?)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Artiste et titre d'une musique, pour chercher d'autres morceaux du même artiste (AutoDJ).
function parseArtistAndTitle(song) {
  const cleaned = normalizeTitleForSearch(song?.name || "");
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

module.exports = {
  LIEN_WEB,
  nettoyerTitre,
  DEFAULT_THUMB,
  getSongThumb,
  canonicalSongId,
  looksLikeOfficialMusic,
  normalizeTitle,
  tokensFromTitle,
  seriesKey,
  tooSimilarTitle,
  nomArtiste,
  songKeyOf,
  estPlaylist,
  parseArtistAndTitle,
};
