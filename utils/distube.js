const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { DisTube, PlayableExtractorPlugin, Song, Playlist, DisTubeError } = require("distube");

// Le plugin officiel @distube/yt-dlp passe --no-call-home, déprécié : yt-dlp écrit alors « Deprecated Feature… »
// sur sa sortie d'erreur, et le plugin mélange cette sortie au JSON (« Unexpected token 'D' »).
// Ici le JSON est lu sur la sortie standard seule, sans ce drapeau. yt-dlp peut aussi utiliser Node pour le défi
// JavaScript de YouTube : sans runtime JavaScript, YouTube ne propose que des formats bridés (lecture saccadée).

// Même emplacement que le paquet @distube/yt-dlp (bin/yt-dlp, téléchargé à l'installation).
const YTDLP_DIR = process.env.YTDLP_DIR || path.join(path.dirname(require.resolve("@distube/yt-dlp")), "..", "bin");
const YTDLP_FICHIER = process.env.YTDLP_FILENAME || (process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
const YTDLP_CHEMIN = path.join(YTDLP_DIR, YTDLP_FICHIER);

// Une vidéo bloquée ne doit pas figer la file d'attente.
const DELAI_YTDLP_MS = 60 * 1000;
const DELAI_SONDE_MS = 20 * 1000;
// Essais pour obtenir un flux audio lisible, dans l'ordre. YouTube peut refuser un client (HTTP 403) sans refuser
// les autres : chaque essai change de client de lecture (player_client). Ces clients n'exigent pas de jeton PO (GVS) ;
// mweb, web et android en exigent un, sans lui yt-dlp saute leurs formats.
const FORMAT_FLUX = "ba/ba*";
const ESSAIS_FLUX = [
  {}, // client par défaut de yt-dlp (tv_samsung, visionos)
  { client: "ios_producer" }, // H.264/AAC, sans runtime JavaScript
  { client: "tv" },
  { client: "tv_downgraded" },
];
// Au-delà de ce délai, on n'essaie plus de nouveau client : la file d'attente ne doit pas rester bloquée.
const DELAI_ESSAIS_FLUX_MS = 45 * 1000;
// Erreurs propres à la vidéo (privée, supprimée, bloquée par pays) : changer de client n'y changera rien.
const ERREUR_VIDEO_DEFINITIVE = /Private video|has been removed|removed by the uploader|available in your country/i;

// Pas de noWarnings : les avertissements de yt-dlp (« WARNING: ... ») expliquent les refus de YouTube dans les logs.
const OPTIONS_INFOS = {
  dumpSingleJson: true,
  preferFreeFormats: true,
  skipDownload: true,
  simulate: true,
  // Un lien « watch?v=…&list=… » ne donne que sa vidéo, pas toute la playlist.
  noPlaylist: true,
  jsRuntimes: "node",
};

function premiereLigne(texte) {
  const lignes = String(texte).split("\n").filter((ligne) => ligne.trim());
  return lignes.find((ligne) => ligne.startsWith("ERROR:")) ?? lignes[0] ?? "";
}

// Les avertissements de yt-dlp (par exemple un jeton PO manquant) disent souvent pourquoi YouTube refuse un flux.
function journaliserAvertissements(avertissements) {
  for (const avertissement of avertissements.slice(0, 3)) console.warn(`[MUSIC]   ${avertissement.slice(0, 300)}`);
}

// { dumpSingleJson: true, format: "ba/ba*" } devient ["--dump-single-json", "--format", "ba/ba*"].
function argumentsYtDlp(options) {
  const args = [];
  for (const [cle, valeur] of Object.entries(options)) {
    if (valeur === undefined || valeur === null || valeur === false) continue;
    const drapeau = "--" + cle.replace(/[A-Z]/g, (lettre) => "-" + lettre.toLowerCase());
    if (valeur === true) args.push(drapeau);
    else args.push(drapeau, String(valeur));
  }
  return args;
}

// Cookies d'un compte YouTube (fichier au format Netscape, variable YTDLP_COOKIES). YouTube demande parfois une
// vérification « pas un robot » aux serveurs : les cookies d'un compte la lèvent le plus souvent.
let cookiesAbsentsSignales = false;

// yt-dlp réécrit le fichier de cookies à chaque exécution : chaque appel travaille donc sur sa propre copie,
// effacée à la fin. Des appels simultanés ne peuvent ainsi pas abîmer le fichier d'origine.
function copierCookiesPourAppel() {
  const source = process.env.YTDLP_COOKIES;
  if (!source) return null;
  if (!fs.existsSync(source)) {
    if (!cookiesAbsentsSignales) {
      cookiesAbsentsSignales = true;
      console.warn(`[MUSIC] YTDLP_COOKIES pointe vers un fichier introuvable : ${source}`);
    }
    return null;
  }
  try {
    const copie = path.join(os.tmpdir(), `tbm-cookies-${process.pid}-${crypto.randomUUID()}.txt`);
    fs.copyFileSync(source, copie);
    return copie;
  } catch (erreur) {
    console.warn(`[MUSIC] Cookies YouTube illisibles (${erreur.code || erreur.message}) : yt-dlp est lancé sans cookies.`);
    return null;
  }
}

// Lance yt-dlp et renvoie son JSON. La sortie standard sert au JSON ; la sortie d'erreur donne les erreurs
// et, recopiées dans « avertissements » quand on les fournit, les lignes « WARNING: » de yt-dlp.
// « delai » : durée maximale de l'appel (60 s par défaut ; la recherche en demande moins).
function lancerYtDlp(url, options, avertissements = [], delai = DELAI_YTDLP_MS) {
  return new Promise((resolve, reject) => {
    const cookies = copierCookiesPourAppel();
    const processus = spawn(YTDLP_CHEMIN, [...argumentsYtDlp({ ...(cookies ? { cookies } : {}), ...options }), url], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const nettoyer = () => {
      if (cookies) fs.rmSync(cookies, { force: true });
    };
    const sortie = [];
    const erreurs = [];
    const minuterie = setTimeout(() => {
      processus.kill("SIGKILL");
      reject(new Error("yt-dlp n'a pas répondu à temps"));
    }, delai);

    processus.stdout.on("data", (morceau) => sortie.push(morceau));
    processus.stderr.on("data", (morceau) => erreurs.push(morceau));
    processus.on("error", (erreur) => {
      clearTimeout(minuterie);
      nettoyer();
      reject(erreur);
    });
    processus.on("close", (code) => {
      clearTimeout(minuterie);
      nettoyer();
      const texteSortie = Buffer.concat(sortie).toString("utf8");
      const texteErreurs = Buffer.concat(erreurs).toString("utf8").trim();
      avertissements.push(...texteErreurs.split("\n").filter((ligne) => ligne.startsWith("WARNING:")));
      if (code !== 0) {
        const lignesErreur = texteErreurs.split("\n").filter((ligne) => ligne.startsWith("ERROR:"));
        return reject(new Error(lignesErreur.join("\n") || texteErreurs || `yt-dlp a quitté avec le code ${code}`));
      }

      let info;
      try {
        info = JSON.parse(texteSortie);
      } catch {
        return reject(new Error(`réponse illisible de yt-dlp : ${texteSortie.slice(0, 200)}`));
      }
      if (!info || typeof info !== "object") return reject(new Error("réponse vide de yt-dlp"));
      resolve(info);
    });
  });
}

// Version de yt-dlp, demandée une seule fois : utile pour savoir si le binaire est récent quand YouTube refuse un flux.
let versionMemorisee = null;
function versionYtDlp() {
  if (!versionMemorisee) {
    versionMemorisee = new Promise((resolve) => {
      const processus = spawn(YTDLP_CHEMIN, ["--version"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      const sortie = [];
      processus.stdout.on("data", (morceau) => sortie.push(morceau));
      processus.on("error", () => resolve("inconnue"));
      processus.on("close", () => resolve(Buffer.concat(sortie).toString("utf8").trim() || "inconnue"));
    });
  }
  return versionMemorisee;
}

// ffmpeg ouvre le flux pendant deux secondes. En cas d'échec, sa dernière ligne d'erreur (par exemple « HTTP error 403 ») est renvoyée.
function sonderFlux(url) {
  return new Promise((resolve) => {
    const processus = spawn("ffmpeg", ["-v", "error", "-i", url, "-t", "2", "-f", "null", "-"], {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    const erreurs = [];
    const minuterie = setTimeout(() => processus.kill("SIGKILL"), DELAI_SONDE_MS);
    processus.stderr.on("data", (morceau) => erreurs.push(morceau));
    processus.on("error", (erreur) => {
      clearTimeout(minuterie);
      resolve({ ok: false, raison: erreur.message });
    });
    processus.on("close", (code, signal) => {
      clearTimeout(minuterie);
      if (code === 0) return resolve({ ok: true });
      const derniereLigne = Buffer.concat(erreurs).toString("utf8").trim().split("\n").pop();
      resolve({ ok: false, raison: derniereLigne || (signal ? `arrêté (${signal})` : `code ${code}`) });
    });
  });
}

class ExtracteurYtDlp extends PlayableExtractorPlugin {
  // Seules les adresses web sont confiées à yt-dlp : une recherche texte est refusée.
  validate(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url);
  }

  async resolve(url, options) {
    const info = await lancerYtDlp(url, OPTIONS_INFOS).catch((erreur) => {
      throw new DisTubeError("YTDLP_ERROR", erreur.message);
    });

    if (Array.isArray(info.entries)) {
      const entrees = info.entries.filter(Boolean);
      if (entrees.length === 0) throw new DisTubeError("YTDLP_ERROR", "La playlist est vide");
      return new Playlist(
        {
          source: String(info.extractor || "yt-dlp"),
          songs: entrees.map((entree) => this.#chanson(entree, options)),
          id: String(info.id),
          name: info.title,
          url: info.webpage_url,
          thumbnail: info.thumbnails?.[0]?.url,
        },
        options
      );
    }
    return this.#chanson(info, options);
  }

  async getStreamURL(song) {
    if (!song.url) {
      throw new DisTubeError("YTDLP_PLUGIN_INVALID_SONG", "Impossible d'obtenir le flux d'une musique sans lien");
    }
    // On garde le premier flux que ffmpeg arrive à ouvrir. Chaque essai change de client de lecture ; un refus
    // est journalisé avec les avertissements de yt-dlp (ils disent souvent pourquoi YouTube refuse).
    const debut = Date.now();
    let raison = "aucun flux audio disponible pour cette musique";
    let extraitUneFois = false;
    let erreurExtraction = "";
    for (const essai of ESSAIS_FLUX) {
      if (Date.now() - debut > DELAI_ESSAIS_FLUX_MS) break;
      const etiquette = `client ${essai.client ?? "par défaut"}`;
      const options = { ...OPTIONS_INFOS, format: FORMAT_FLUX };
      if (essai.client) options.extractorArgs = `youtube:player_client=${essai.client}`;
      const avertissements = [];
      let info;
      try {
        info = await lancerYtDlp(song.url, options, avertissements);
      } catch (erreur) {
        erreurExtraction = erreur.message;
        if (ERREUR_VIDEO_DEFINITIVE.test(erreur.message)) throw new DisTubeError("YTDLP_ERROR", erreur.message);
        console.warn(`[MUSIC] yt-dlp (${etiquette}) a échoué pour ${song.url} : ${premiereLigne(erreur.message)}`);
        journaliserAvertissements(avertissements);
        continue;
      }
      if (Array.isArray(info.entries)) {
        throw new DisTubeError("YTDLP_ERROR", "Impossible d'obtenir le flux d'une playlist entière");
      }
      extraitUneFois = true;
      if (!info.url) continue;
      const sonde = await sonderFlux(info.url);
      if (sonde.ok) return info.url;
      raison = sonde.raison;
      console.warn(`[MUSIC] ${etiquette} refusé pour ${song.url} : ${sonde.raison}`);
      journaliserAvertissements(avertissements);
    }
    if (!extraitUneFois) throw new DisTubeError("YTDLP_ERROR", erreurExtraction || "yt-dlp n'a renvoyé aucun flux");
    console.warn(`[MUSIC] Aucun flux accepté pour ${song.url} (yt-dlp ${await versionYtDlp()}).`);
    throw new DisTubeError("FLUX_REFUSE", raison);
  }

  getRelatedSongs() {
    return [];
  }

  // Musique dont les informations sont déjà connues (recherche, lien lu) : DisTube ne relance pas yt-dlp pour la créer.
  creerChanson(info, options = {}) {
    return this.#chanson(info, options);
  }

  #chanson(info, options) {
    return new Song(
      {
        plugin: this,
        source: String(info.extractor || "yt-dlp"),
        playFromSource: true,
        id: info.id,
        name: info.title || info.fulltitle || "Musique sans titre",
        url: info.webpage_url || info.original_url,
        isLive: info.is_live,
        thumbnail: info.thumbnail || info.thumbnails?.[0]?.url,
        duration: info.is_live ? 0 : info.duration,
        uploader: { name: info.uploader, url: info.uploader_url },
        views: info.view_count,
        likes: info.like_count,
        dislikes: info.dislike_count,
        reposts: info.repost_count,
        ageRestricted: Boolean(info.age_limit) && info.age_limit >= 18,
      },
      options
    );
  }
}

// Une seule instance du plugin : les musiques créées par la recherche doivent pointer vers lui.
const extracteurYtDlp = new ExtracteurYtDlp();

// Une seule instance DisTube pour tout le bot (créée dans index.js).
function creerDisTube(bot) {
  versionYtDlp().then((version) => console.log(`[MUSIC] yt-dlp version ${version}`));
  return new DisTube(bot, {
    plugins: [extracteurYtDlp],
    emitNewSongOnly: true,
    ffmpeg: {
      args: {
        global: { loglevel: "error" },
        // Si le flux est coupé en cours de route, ffmpeg tente de se reconnecter au lieu d'arrêter la musique.
        input: { reconnect_on_network_error: 1 },
      },
    },
  });
}

module.exports = { creerDisTube, ExtracteurYtDlp, extracteurYtDlp, argumentsYtDlp, lancerYtDlp, sonderFlux, OPTIONS_INFOS };
