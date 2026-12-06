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
// Si les deux échouent, c'est l'erreur de YouTube qui remonte : elle explique le mieux la panne.
async function chercherAvecSecours(requete, limite, secours) {
  try {
    return await chercherSur("ytsearch", requete, limite);
  } catch (erreurYouTube) {
    if (!secours || process.env.RECHERCHE_SOUNDCLOUD === "0") throw erreurYouTube;
    console.warn("[MUSIC] YouTube ne répond pas à la recherche : essai sur SoundCloud.");
    try {
      return await chercherSur("scsearch", requete, limite);
    } catch {
      throw erreurYouTube;
    }
  }
}

// Cause lisible d'une recherche en échec, à montrer dans le salon : sans elle, on ne sait pas si YouTube refuse le
// serveur, si yt-dlp manque ou si le réseau coupe. Renvoie null pour une erreur inconnue (pas de détail brut en public).
function raisonIndisponible(erreur) {
  const texte = String(erreur?.message ?? erreur ?? "");
  if (/not a bot|pas un robot/i.test(texte)) return "YouTube demande une vérification « pas un robot » au serveur.";
  if (/HTTP Error 429|Too Many Requests/i.test(texte)) return "YouTube limite les requêtes pour le moment.";
  if (/pas répondu à temps/i.test(texte)) return "La recherche a pris trop de temps.";
  if (/ENOENT|EACCES/.test(texte)) return "yt-dlp est introuvable sur le serveur.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timed out|Unable to connect|Tunnel connection/i.test(texte)) {
    return "Le serveur n'arrive pas à joindre les sites de musique.";
  }
  if (/HTTP Error 403|Forbidden/i.test(texte)) return "YouTube refuse les requêtes du serveur.";
  if (/Unable to download webpage/i.test(texte)) return "Le serveur n'arrive pas à joindre les sites de musique.";
  return null;
}

// Au démarrage : une recherche de test par plateforme. Les logs disent ainsi tout de suite si la recherche répond.
// Ne lève jamais d'erreur : chercherSur écrit déjà la cause dans les logs.
async function verifierRecherche() {
  for (const prefixe of ["ytsearch", "scsearch"]) {
    const debut = Date.now();
    try {
      const resultats = await chercherSur(prefixe, "musique", 1);
      console.log(`[MUSIC] Test de recherche ${prefixe} : OK (${resultats.length} résultat en ${Date.now() - debut} ms)`);
    } catch {
      // Cause déjà écrite dans les logs.
    }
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

module.exports = { rechercher, meilleurResultat, lireLien, nettoyerRequete, versInformations, raisonIndisponible, verifierRecherche };
