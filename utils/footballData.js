// Données du match du PSG : football-data.org (API v4). L'offre gratuite couvre la Ligue 1 et la Ligue des champions.
// Le jeton part dans l'en-tête X-Auth-Token. L'offre gratuite accepte 10 requêtes par minute, sans plafond journalier.
// Les réponses sont ramenées au format que lit le suivi (utils/football.js).
const URL_BASE = "https://api.football-data.org/v4";
const PSG_ID = 524;

// Statut football-data.org → code interne du suivi. IN_PLAY se lit à part : voir codeStatut.
const CODES = {
  SCHEDULED: "NS",
  TIMED: "NS",
  PAUSED: "HT",
  EXTRA_TIME: "ET",
  PENALTY_SHOOTOUT: "P",
  FINISHED: "FT",
  AWARDED: "FT",
  SUSPENDED: "SUSP",
  POSTPONED: "PST",
  CANCELLED: "CANC",
};

// En jeu, la mi-temps se lit dans le score : il n'est renseigné qu'à partir de la seconde période.
function codeStatut(match) {
  if (match.status === "IN_PLAY") return match.score?.halfTime?.home != null ? "2H" : "1H";
  return CODES[match.status] ?? "INCONNU";
}

// Match ramené au format du suivi : les scores sont exprimés du point de vue du PSG.
function normaliser(match) {
  const domicile = match.homeTeam?.id === PSG_ID;
  const score = match.score?.fullTime ?? {};
  return {
    id: match.id,
    coup: Date.parse(match.utcDate),
    statut: codeStatut(match),
    elapsed: match.minute ?? null,
    extra: match.injuryTime ?? null,
    adversaire: (domicile ? match.awayTeam : match.homeTeam)?.name ?? "Adversaire",
    butsPSG: (domicile ? score.home : score.away) ?? 0,
    butsAdv: (domicile ? score.away : score.home) ?? 0,
  };
}

// Une requête. Les refus sont annotés pour que le suivi réagisse : accès refusé par l'offre, ou quota dépassé.
async function requete(jeton, chemin, params) {
  // Chargé à l'appel : le calcul du suivi reste utilisable sans cette dépendance réseau (tests).
  const axios = require("axios");
  try {
    const res = await axios.get(`${URL_BASE}${chemin}`, {
      headers: { "X-Auth-Token": jeton },
      params,
      timeout: 10_000,
    });
    return res.data;
  } catch (erreur) {
    const statut = erreur.response?.status;
    const detail = erreur.response?.data?.message ?? erreur.message;
    throw Object.assign(new Error(`HTTP ${statut ?? "réseau"} : ${detail}`), {
      refusAcces: statut === 403,
      quotaDepasse: statut === 429,
    });
  }
}

// Contrat du suivi : { team, from, to } pour le calendrier du PSG, { id } pour un match. Renvoie { liste }.
async function appelerFootballData(jeton, params) {
  if (params.id !== undefined) {
    return { liste: [await requete(jeton, `/matches/${params.id}`)] };
  }
  const donnees = await requete(jeton, `/teams/${params.team}/matches`, {
    dateFrom: params.from,
    dateTo: params.to,
    limit: 100,
  });
  return { liste: donnees.matches ?? [] };
}

module.exports = { appelerFootballData, normaliser, PSG_ID };
