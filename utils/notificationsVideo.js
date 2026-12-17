// Notifications par serveur : nouvelles vidéos YouTube (flux Atom officiel) et directs Kick (API officielle).
// Un premier passage est silencieux : ce qui est déjà publié ou déjà en direct est noté, sans annonce.
// Une même vidéo ou un même direct n'est jamais annoncé deux fois (l'état est gardé en base).
// Kick n'est actif que si un jeton d'accès Kick est configuré (config.kick.accessToken) ; sinon Kick est signalé comme
// désactivé. Le rafraîchissement du jeton n'est pas géré : un jeton expiré met Kick en pause jusqu'à sa mise à jour.
const NotificationVideo = require("../models/notificationsVideo");
const { requeteJson, requeteTexte } = require("./http");

const PLATEFORMES = ["youtube", "kick"];
const MAX_PAR_SERVEUR = 10;
const PERIODE_PASSAGE_MS = 2 * 60 * 1000;
const PERIODE_YOUTUBE_MS = 10 * 60 * 1000;
const MAX_ANNONCES_PAR_PASSAGE = 5;
const MAX_DEJA_VUS = 60;
const TAILLE_LOT_KICK = 50;
const URL_FLUX_YOUTUBE = "https://www.youtube.com/feeds/videos.xml";
const URL_CHAINES_KICK = "https://api.kick.com/public/v1/channels";

const etat = {
  jetonKick: null,
  dernierControleYoutube: new Map(), // identifiant d'abonnement -> instant du dernier contrôle
  passageEnCours: false,
  jetonKickRefuseSignale: false,
};

function tronquer(texte, maximum) {
  return texte.length > maximum ? `${texte.slice(0, maximum - 1)}…` : texte;
}

// --- Configuration ---

// Kick n'est utilisable qu'avec un jeton d'accès configuré. Le jeton n'est jamais affiché.
function definirJetonKick(jeton) {
  etat.jetonKick = typeof jeton === "string" && jeton.trim() ? jeton.trim() : null;
  etat.jetonKickRefuseSignale = false;
}

function kickDisponible() {
  return etat.jetonKick !== null;
}

// --- Identifiants saisis ---

// Identifiant de chaîne YouTube (UC suivi de 22 caractères), donné tel quel ou dans un lien youtube.com/channel/.
function identifiantYoutube(saisie) {
  const texte = String(saisie ?? "").trim();
  const trouve = texte.match(/UC[A-Za-z0-9_-]{22}/);
  if (!trouve) return null;
  return trouve[0] === texte || /youtube\.com\/channel\//i.test(texte) ? trouve[0] : null;
}

// Nom de chaîne Kick (slug), donné tel quel ou dans un lien kick.com/<nom>.
function slugKick(saisie) {
  const texte = String(saisie ?? "").trim().toLowerCase();
  const depuisLien = texte.match(/kick\.com\/([a-z0-9_-]{3,25})(?=[/?#]|$)/);
  const candidat = depuisLien ? depuisLien[1] : texte;
  return /^[a-z0-9_-]{3,25}$/.test(candidat) ? candidat : null;
}

function identifiantPour(plateforme, saisie) {
  return plateforme === "youtube" ? identifiantYoutube(saisie) : slugKick(saisie);
}

// --- Flux YouTube ---

const ENTITES_NOMMEES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decoderEntites(texte) {
  return texte.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (entite, corps) => {
    if (corps[0] === "#") {
      const code = corps[1].toLowerCase() === "x" ? parseInt(corps.slice(2), 16) : parseInt(corps.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entite;
    }
    return ENTITES_NOMMEES[corps.toLowerCase()] ?? entite;
  });
}

// Un flux Atom valide contient un élément <feed> ; une page de blocage ou d'erreur n'en contient pas.
function ressembleAFlux(xml) {
  return /<feed[\s>]/.test(String(xml ?? ""));
}

// Les vidéos d'un flux Atom YouTube, dans l'ordre du flux (du plus récent au plus ancien).
function lireVideos(xml) {
  const videos = [];
  for (const bloc of String(xml ?? "").match(/<entry>[\s\S]*?<\/entry>/g) ?? []) {
    const id = bloc.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]?.trim();
    if (!id) continue;
    videos.push({
      id,
      titre: decoderEntites(bloc.match(/<title>([^<]*)<\/title>/)?.[1] ?? "").trim(),
      url: decoderEntites(bloc.match(/<link rel="alternate" href="([^"]+)"/)?.[1] ?? `https://www.youtube.com/watch?v=${id}`),
      auteur: decoderEntites(bloc.match(/<author>\s*<name>([^<]*)<\/name>/)?.[1] ?? "").trim(),
    });
  }
  return videos;
}

function fusionnerDejaVus(recents, anciens) {
  return [...new Set([...recents, ...anciens])].slice(0, MAX_DEJA_VUS);
}

// Ce qu'un passage fait d'un abonnement YouTube. Premier passage : silencieux. Ensuite, les vidéos inconnues sont
// annoncées de la plus ancienne à la plus récente, sans dépasser MAX_ANNONCES_PAR_PASSAGE (les plus récentes gardées).
function decideYoutube(abonnement, videos) {
  const connues = new Set(abonnement.dejaVus ?? []);
  const nouvelles = videos.filter((video) => !connues.has(video.id));
  const annonces = abonnement.initialisee ? nouvelles.slice(0, MAX_ANNONCES_PAR_PASSAGE).reverse() : [];
  return {
    annonces,
    miseAJour: {
      initialisee: true,
      dejaVus: fusionnerDejaVus(videos.map((video) => video.id), abonnement.dejaVus ?? []),
    },
  };
}

// --- API Kick ---

// État des chaînes d'une réponse de l'API : nom → { enDirect, debut, titre, categorie }.
function lireChainesKick(corps) {
  const chaines = new Map();
  for (const item of corps?.data ?? []) {
    const slug = String(item.slug ?? "").toLowerCase();
    if (!slug) continue;
    const flux = item.stream ?? {};
    chaines.set(slug, {
      enDirect: flux.is_live === true,
      debut: flux.start_time ?? null,
      titre: String(item.stream_title ?? "").trim(),
      categorie: String(item.category?.name ?? "").trim(),
    });
  }
  return chaines;
}

// Ce qu'un passage fait d'un abonnement Kick. Premier passage : silencieux. Une annonce part au début d'un direct,
// c'est-à-dire quand son heure de début diffère de celle déjà annoncée (un même direct n'est jamais annoncé deux fois).
function decideKick(abonnement, chaine) {
  if (!abonnement.initialisee) {
    return {
      annonce: false,
      miseAJour: { initialisee: true, enDirect: chaine.enDirect, debutAnnonce: chaine.enDirect ? chaine.debut : null },
    };
  }
  if (!chaine.enDirect) {
    return { annonce: false, miseAJour: { enDirect: false } };
  }
  // Sans heure de début, seul le passage hors ligne → en ligne compte comme un nouveau direct.
  const nouveauDirect = chaine.debut !== null
    ? chaine.debut !== abonnement.debutAnnonce
    : !abonnement.enDirect;
  return {
    annonce: nouveauDirect,
    miseAJour: { enDirect: true, debutAnnonce: chaine.debut ?? abonnement.debutAnnonce },
  };
}

// --- Textes des annonces (aucune mention notifiée) ---

function texteAnnonceVideo(video, identifiant) {
  const auteur = video.auteur || identifiant;
  return `📺 **${auteur}** a publié une nouvelle vidéo : **${tronquer(video.titre || "Sans titre", 200)}**\n${video.url}`;
}

function texteAnnonceKick(slug, chaine) {
  const categorie = chaine.categorie ? `\nCatégorie : ${tronquer(chaine.categorie, 100)}` : "";
  return `🟢 **${slug}** est en direct sur Kick : **${tronquer(chaine.titre || "Sans titre", 200)}**${categorie}\nhttps://kick.com/${slug}`;
}

// --- Appels distants (remplaçables dans les tests) ---

async function lireFluxYoutube(identifiant) {
  const url = new URL(URL_FLUX_YOUTUBE);
  url.searchParams.set("channel_id", identifiant);
  return requeteTexte(url.toString());
}

// Interroge Kick pour un lot de noms ; renvoie la réponse, ou null si la requête a échoué.
async function interrogerKick(noms) {
  const url = new URL(URL_CHAINES_KICK);
  for (const nom of noms) url.searchParams.append("slug", nom);
  try {
    const corps = await requeteJson(url.toString(), { headers: { Authorization: `Bearer ${etat.jetonKick}` } });
    etat.jetonKickRefuseSignale = false;
    return corps;
  } catch (erreur) {
    if (erreur.response?.status === 401 || erreur.response?.status === 403) {
      if (!etat.jetonKickRefuseSignale) {
        console.error("[NOTIF VIDEO] Kick a refusé le jeton (HTTP " + erreur.response.status + ") : Kick est en pause jusqu'à la mise à jour du jeton.");
        etat.jetonKickRefuseSignale = true;
      }
    } else {
      console.error("[NOTIF VIDEO] Kick injoignable :", erreur.code ?? erreur.message);
    }
    return null;
  }
}

async function envoyer(salon, contenu) {
  await salon.send({ content: contenu, allowedMentions: { parse: [] } });
}

// --- Passages ---

async function passageYoutube(bot, abonnement, { lire = lireFluxYoutube } = {}) {
  let xml;
  try {
    xml = await lire(abonnement.identifiant);
  } catch (erreur) {
    console.error(`[NOTIF VIDEO] Flux YouTube ${abonnement.identifiant} illisible :`, erreur.code ?? erreur.message);
    return;
  }
  if (!ressembleAFlux(xml)) {
    console.error(`[NOTIF VIDEO] Flux YouTube ${abonnement.identifiant} : réponse inattendue, rien n'est changé.`);
    return;
  }
  const { annonces, miseAJour } = decideYoutube(abonnement, lireVideos(xml));
  const salon = bot.channels.cache.get(abonnement.salonID);
  // Salon introuvable : rien n'est noté, le passage suivant réessaiera.
  if (annonces.length > 0 && !salon) return;
  for (const video of annonces) {
    await envoyer(salon, texteAnnonceVideo(video, abonnement.identifiant))
      .catch((erreur) => console.error("[NOTIF VIDEO] Envoi impossible :", erreur.message));
  }
  await NotificationVideo.updateOne({ _id: abonnement._id }, { $set: miseAJour });
}

async function passageKick(bot, abonnements, { interroger = interrogerKick } = {}) {
  const noms = [...new Set(abonnements.map((abonnement) => abonnement.identifiant))];
  const chaines = new Map();
  for (let i = 0; i < noms.length; i += TAILLE_LOT_KICK) {
    const corps = await interroger(noms.slice(i, i + TAILLE_LOT_KICK));
    // Réponse absente : on ne conclut rien, le passage suivant réessaiera.
    if (corps === null) return;
    for (const [nom, chaine] of lireChainesKick(corps)) chaines.set(nom, chaine);
  }

  for (const abonnement of abonnements) {
    const chaine = chaines.get(abonnement.identifiant);
    if (!chaine) continue;
    const { annonce, miseAJour } = decideKick(abonnement, chaine);
    const salon = bot.channels.cache.get(abonnement.salonID);
    if (annonce && !salon) continue;
    if (annonce) {
      await envoyer(salon, texteAnnonceKick(abonnement.identifiant, chaine))
        .catch((erreur) => console.error("[NOTIF VIDEO] Envoi impossible :", erreur.message));
    }
    await NotificationVideo.updateOne({ _id: abonnement._id }, { $set: miseAJour });
  }
}

// Un passage ne se lance jamais pendant un autre. Kick est interrogé à chaque passage ; un flux YouTube au plus
// toutes les 10 minutes.
async function passage(bot, maintenant = Date.now()) {
  if (etat.passageEnCours) return;
  etat.passageEnCours = true;
  try {
    const abonnements = await NotificationVideo.find({}).lean();

    const kick = abonnements.filter((abonnement) => abonnement.plateforme === "kick");
    if (kick.length > 0 && kickDisponible()) {
      await passageKick(bot, kick).catch((erreur) => console.error("[NOTIF VIDEO] Passage Kick :", erreur));
    }

    for (const abonnement of abonnements.filter((a) => a.plateforme === "youtube")) {
      const cle = String(abonnement._id);
      if (maintenant - (etat.dernierControleYoutube.get(cle) ?? 0) < PERIODE_YOUTUBE_MS) continue;
      etat.dernierControleYoutube.set(cle, maintenant);
      await passageYoutube(bot, abonnement).catch((erreur) => console.error("[NOTIF VIDEO] Passage YouTube :", erreur));
    }
  } finally {
    etat.passageEnCours = false;
  }
}

function demarrerNotificationsVideo(bot, { jetonKick = null } = {}) {
  definirJetonKick(jetonKick);
  setInterval(() => {
    passage(bot).catch((erreur) => console.error("[NOTIF VIDEO] Passage :", erreur));
  }, PERIODE_PASSAGE_MS);
}

// --- Gestion par les administrateurs ---

// Vérifie qu'une chaîne existe sur la plateforme : vrai ou faux. Lève une erreur si la plateforme ne répond pas,
// pour qu'une panne passagère ne soit pas prise pour une chaîne inexistante.
async function verifierDistant(plateforme, identifiant, { lire = lireFluxYoutube, interroger = interrogerKick } = {}) {
  if (plateforme === "youtube") {
    let xml;
    try {
      xml = await lire(identifiant);
    } catch (erreur) {
      if (erreur.response?.status === 404) return false;
      throw erreur;
    }
    if (!ressembleAFlux(xml)) throw new Error("réponse YouTube inattendue");
    return true;
  }
  const corps = await interroger([identifiant]);
  if (corps === null) throw new Error("Kick n'a pas répondu");
  return lireChainesKick(corps).has(identifiant);
}

async function ajouterAbonnement({ serverID, plateforme, saisie, salonID, verifier = verifierDistant }) {
  if (!PLATEFORMES.includes(plateforme)) {
    return { ok: false, erreur: "la plateforme doit être youtube ou kick." };
  }
  if (plateforme === "kick" && !kickDisponible()) {
    return { ok: false, erreur: "Kick est désactivé : aucun jeton d'accès Kick n'est configuré pour le bot." };
  }
  const identifiant = identifiantPour(plateforme, saisie);
  if (!identifiant) {
    return {
      ok: false,
      erreur: plateforme === "youtube"
        ? "identifiant YouTube invalide : donne l'identifiant de la chaîne (UC…) ou son lien youtube.com/channel/UC…"
        : "nom Kick invalide : donne le nom de la chaîne ou son lien kick.com/…",
    };
  }

  const dejaLa = Boolean(await NotificationVideo.exists({ serverID, plateforme, identifiant }));
  if (!dejaLa) {
    const nombre = await NotificationVideo.countDocuments({ serverID });
    if (nombre >= MAX_PAR_SERVEUR) {
      return { ok: false, erreur: `ce serveur a déjà ${MAX_PAR_SERVEUR} abonnements. Retire-en un avant d'en ajouter.` };
    }
  }
  let existe;
  try {
    existe = await verifier(plateforme, identifiant);
  } catch {
    return {
      ok: false,
      erreur: plateforme === "youtube"
        ? "YouTube n'a pas répondu : réessaie dans quelques minutes."
        : "Kick n'a pas répondu (service indisponible, ou jeton d'accès à mettre à jour) : réessaie plus tard.",
    };
  }
  if (!existe) {
    return { ok: false, erreur: "chaîne introuvable sur la plateforme (vérifie l'identifiant)." };
  }

  await NotificationVideo.updateOne(
    { serverID, plateforme, identifiant },
    {
      $set: { salonID },
      $setOnInsert: { initialisee: false, dejaVus: [], enDirect: false, debutAnnonce: null, creeLe: new Date() },
    },
    { upsert: true }
  );
  return { ok: true, identifiant, remplacee: dejaLa };
}

async function supprimerAbonnement({ serverID, plateforme, saisie }) {
  const identifiant = identifiantPour(plateforme, saisie);
  if (!identifiant) return false;
  const resultat = await NotificationVideo.deleteOne({ serverID, plateforme, identifiant });
  return resultat.deletedCount === 1;
}

async function listerAbonnements(serverID) {
  return NotificationVideo.find({ serverID }).sort({ creeLe: 1 }).lean();
}

module.exports = {
  PLATEFORMES,
  MAX_PAR_SERVEUR,
  MAX_ANNONCES_PAR_PASSAGE,
  identifiantYoutube,
  slugKick,
  decoderEntites,
  lireVideos,
  decideYoutube,
  lireChainesKick,
  decideKick,
  texteAnnonceVideo,
  texteAnnonceKick,
  definirJetonKick,
  kickDisponible,
  passageYoutube,
  passageKick,
  passage,
  verifierDistant,
  ajouterAbonnement,
  supprimerAbonnement,
  listerAbonnements,
  demarrerNotificationsVideo,
};
