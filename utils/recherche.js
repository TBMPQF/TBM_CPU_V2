// Recherche de musiques par texte. yt-dlp interroge YouTube (ytsearch), comme il lit déjà les liens pour la lecture :
// cela remplace yt-search, qui lisait le HTML de YouTube et ne renvoyait plus rien (« Aucun résultat trouvé »).
const { lancerYtDlp, OPTIONS_INFOS } = require("./distube");

const NB_RESULTATS = 5;
const DELAI_RECHERCHE_MS = 20 * 1000;
const DUREE_CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const LONGUEUR_MAX_REQUETE = 100;
// Un extrait de moins d'une minute (Short, bout de vidéo) est rarement la musique cherchée : on le préfère en dernier.
const DUREE_PREFEREE_S = 60;
// Identifiant d'une vidéo YouTube.
const ID_YOUTUBE = /^[A-Za-z0-9_-]{11}$/;

// Mémoire des recherches : une même requête n'appelle yt-dlp qu'une fois pendant quelques minutes.
const cache = new Map(); // clé → { expire, promesse }

// Requête tapée dans le salon : sans retour à la ligne ni caractère de contrôle, longueur bornée.
function nettoyerRequete(texte) {
  return String(texte ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LONGUEUR_MAX_REQUETE);
}

// Entrée d'une recherche (format « à plat » de yt-dlp) → informations complètes d'une musique.
// DisTube peut ainsi créer la musique sans relancer yt-dlp pour la lire.
function versInformations(entree, youtube) {
  if (!entree || typeof entree !== "object") return null;

  let lien;
  if (youtube) {
    if (!ID_YOUTUBE.test(String(entree.id ?? ""))) return null;
    lien = `https://www.youtube.com/watch?v=${entree.id}`;
  } else {
    lien = entree.webpage_url || entree.url;
    if (typeof lien !== "string" || !/^https?:\/\//i.test(lien)) return null;
  }

  const duree = Number(entree.duration);
  return {
    id: String(entree.id ?? lien),
    title: entree.title || "Musique sans titre",
    webpage_url: lien,
    extractor: youtube ? "youtube" : "soundcloud",
    duration: Number.isFinite(duree) && duree > 0 ? duree : undefined,
    is_live: entree.is_live === true || entree.live_status === "is_live",
    uploader: entree.channel || entree.uploader,
    uploader_url: entree.channel_url || entree.uploader_url,
    view_count: entree.view_count,
    thumbnail: entree.thumbnail,
  };
}

// Résultats d'une recherche sur une plateforme : ytsearch = YouTube, scsearch = SoundCloud.
async function chercherSur(prefixe, requete, limite) {
  const avertissements = [];
  let info;
  try {
    info = await lancerYtDlp(
      `${prefixe}${limite}:${requete}`,
      { ...OPTIONS_INFOS, flatPlaylist: true },
      avertissements,
      DELAI_RECHERCHE_MS
    );
  } catch (erreur) {
    console.warn(`[MUSIC] Recherche ${prefixe} « ${requete} » échouée : ${erreur.message.split("\n")[0]}`);
    // Les avertissements de yt-dlp expliquent souvent le refus (par exemple une vérification « pas un robot »).
    for (const avertissement of avertissements.slice(0, 3)) console.warn(`[MUSIC]   ${avertissement.slice(0, 300)}`);
    throw erreur;
  }
  const entrees = Array.isArray(info.entries) ? info.entries : [];
  return entrees.map((entree) => versInformations(entree, prefixe === "ytsearch")).filter(Boolean);
}

// YouTube d'abord. SoundCloud ne sert qu'en secours, quand YouTube ne répond pas (RECHERCHE_SOUNDCLOUD=0 le désactive).
async function chercherAvecSecours(requete, limite, secours) {
  try {
    return await chercherSur("ytsearch", requete, limite);
  } catch (erreur) {
    if (!secours || process.env.RECHERCHE_SOUNDCLOUD === "0") throw erreur;
    console.warn("[MUSIC] YouTube ne répond pas à la recherche : essai sur SoundCloud.");
    return chercherSur("scsearch", requete, limite);
  }
}

// Musiques trouvées pour un texte (tableau vide si rien ne correspond). Lève une erreur si la recherche est indisponible.
// Avec « secours », SoundCloud peut prendre le relais si YouTube échoue.
function rechercher(texte, { limite = NB_RESULTATS, secours = false } = {}) {
  const requete = nettoyerRequete(texte);
  if (!requete) return Promise.resolve([]);

  const cle = `${secours ? "secours" : "youtube"}|${limite}|${requete.toLowerCase()}`;
  const memorise = cache.get(cle);
  if (memorise && memorise.expire > Date.now()) return memorise.promesse;

  const promesse = chercherAvecSecours(requete, limite, secours);
  cache.set(cle, { expire: Date.now() + DUREE_CACHE_MS, promesse });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  // Un échec n'est pas gardé en mémoire : la requête suivante réessaie.
  promesse.catch(() => {
    if (cache.get(cle)?.promesse === promesse) cache.delete(cle);
  });
  return promesse;
}

// Le premier résultat n'est pas toujours le bon : on écarte les directs et on préfère un extrait d'au moins une minute.
function meilleurResultat(resultats) {
  const candidats = (resultats || []).filter((resultat) => !resultat.is_live);
  return candidats.find((resultat) => (resultat.duration ?? 0) >= DUREE_PREFEREE_S) ?? candidats[0] ?? null;
}

// Informations d'un lien (une seule vidéo, même si le lien contient aussi une playlist).
async function lireLien(url) {
  const info = await lancerYtDlp(url, OPTIONS_INFOS);
  if (Array.isArray(info.entries)) throw new Error("lien de playlist");
  return info;
}

module.exports = { rechercher, meilleurResultat, lireLien, nettoyerRequete, versInformations };
