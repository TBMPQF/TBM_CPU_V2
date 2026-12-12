// Paroles : formulations de recherche tirées du titre, puis recherche sur Genius.
// Fonctions sans état, déplacées telles quelles depuis music.js.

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

// Le client Genius est fourni par music.js, qui lit la configuration.
async function fetchLyricsWithFallbacks(queries, Client) {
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

module.exports = { parseArtistAndTitle, buildLyricsQueries, fetchLyricsWithFallbacks };
