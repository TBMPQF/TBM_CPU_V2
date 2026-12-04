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
// Un lien est essayé dans ces formats, dans l'ordre : YouTube refuse parfois un format sans refuser les autres.
const FORMATS_FLUX = ["ba/ba*", "bestaudio/best", "best[height<=360]/best"];
const DELAI_SONDE_MS = 20 * 1000;

const OPTIONS_INFOS = {
  dumpSingleJson: true,
  noWarnings: true,
  preferFreeFormats: true,
  skipDownload: true,
  simulate: true,
  jsRuntimes: "node",
};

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

// Lance yt-dlp et renvoie son JSON. La sortie standard sert au JSON, la sortie d'erreur ne sert qu'aux erreurs.
function lancerYtDlp(url, options) {
  return new Promise((resolve, reject) => {
    const processus = spawn(YTDLP_CHEMIN, [...argumentsYtDlp(options), url], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const sortie = [];
    const erreurs = [];
    const minuterie = setTimeout(() => {
      processus.kill("SIGKILL");
      reject(new Error("yt-dlp n'a pas répondu à temps"));
    }, DELAI_YTDLP_MS);

    processus.stdout.on("data", (morceau) => sortie.push(morceau));
    processus.stderr.on("data", (morceau) => erreurs.push(morceau));
    processus.on("error", (erreur) => {
      clearTimeout(minuterie);
      reject(erreur);
    });
    processus.on("close", (code) => {
      clearTimeout(minuterie);
      const texteSortie = Buffer.concat(sortie).toString("utf8");
      const texteErreurs = Buffer.concat(erreurs).toString("utf8").trim();
      if (code !== 0) return reject(new Error(texteErreurs || `yt-dlp a quitté avec le code ${code}`));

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
    // Un format refusé par YouTube (HTTP 403, par exemple) ne bloque pas les autres : on garde le premier flux que ffmpeg arrive à ouvrir.
    let raison = "aucun flux audio disponible pour cette musique";
    for (const format of FORMATS_FLUX) {
      const info = await lancerYtDlp(song.url, { ...OPTIONS_INFOS, format }).catch((erreur) => {
        throw new DisTubeError("YTDLP_ERROR", erreur.message);
      });
      if (Array.isArray(info.entries)) {
        throw new DisTubeError("YTDLP_ERROR", "Impossible d'obtenir le flux d'une playlist entière");
      }
      if (!info.url) continue;
      const sonde = await sonderFlux(info.url);
      if (sonde.ok) return info.url;
      raison = sonde.raison;
      console.warn(`[MUSIC] Format « ${format} » refusé pour ${song.url} : ${sonde.raison}`);
    }
    throw new DisTubeError("FLUX_REFUSE", raison);
  }

  getRelatedSongs() {
    return [];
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

// Une seule instance DisTube pour tout le bot (créée dans index.js).
function creerDisTube(bot) {
  return new DisTube(bot, {
    plugins: [new ExtracteurYtDlp()],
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

module.exports = { creerDisTube, ExtracteurYtDlp, argumentsYtDlp, lancerYtDlp, sonderFlux, OPTIONS_INFOS };
