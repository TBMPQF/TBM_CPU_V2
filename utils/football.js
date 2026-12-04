// Suivi du match du PSG dans l'activité du bot.
// L'API-Football n'est interrogée que pendant les matchs, avec un quota journalier maîtrisé :
// - le calendrier est lu une fois par jour (1 appel) ;
// - le suivi commence 10 min avant le coup d'envoi, interroge l'API toutes les 3 min pendant le jeu
//   et toutes les 5 min en mi-temps ou en interruption, puis s'arrête à la fin du match ;
// - hors match, aucun appel. Le nombre d'appels restants est lu dans chaque réponse : le suivi s'arrête s'il est presque épuisé.
const { afficherActiviteMatch, effacerActiviteMatch } = require("./activite");

const PSG_ID = 85;
const URL_FIXTURES = "https://v3.football.api-sports.io/fixtures";

const MINUTE = 60 * 1000;
const HEURE = 60 * MINUTE;
const JOUR = 24 * HEURE;

const PERIODE_CONTROLE_MS = MINUTE; // l'état du suivi est contrôlé chaque minute, sans appel à l'API
const AVANT_COUP_MS = 10 * MINUTE; // le suivi commence 10 min avant le coup d'envoi
const FENETRE_MAX_MS = 4 * HEURE; // au-delà de 4 h après le coup d'envoi, le suivi s'arrête
const AFFICHAGE_FIN_MS = 15 * MINUTE; // le score final reste affiché 15 min
const RELECTURE_CALENDRIER_MS = JOUR; // le calendrier est relu une fois par jour
const NOUVEL_ESSAI_CALENDRIER_MS = 10 * MINUTE;
const DELAI_JEU_MS = 3 * MINUTE; // pendant le jeu : un appel toutes les 3 min
const DELAI_PAUSE_MS = 5 * MINUTE; // mi-temps ou interruption : un appel toutes les 5 min
const RETARD_COUP_ENVOI_MS = 30 * MINUTE; // au-delà, le coup d'envoi est considéré comme retardé
const DELAI_RETARD_MS = 15 * MINUTE; // coup d'envoi retardé : un appel toutes les 15 min
const QUOTA_JOUR_MAX = 90; // l'offre gratuite donne 100 appels par jour (UTC) : on garde une marge
const QUOTA_RESERVE = 5; // plus d'appel si l'API annonce moins de 5 appels restants

const JEU = ["1H", "2H", "ET", "LIVE", "P"];
const MI_TEMPS = ["HT", "BT"];
const INTERROMPU = ["SUSP", "INT"];
const AVANT = ["TBD", "NS"];
const FIN = ["FT", "AET", "PEN"];
const ANNULE = ["PST", "CANC", "ABD", "AWD", "WO"];
// Fin du temps réglementaire : au-delà, la minute s'affiche « 45+2' » ou « 90+3' ».
const FIN_TEMPS = { "1H": 45, "2H": 90, ET: 120, LIVE: 90 };

const delaiSelonStatut = (statut) =>
  MI_TEMPS.includes(statut) || INTERROMPU.includes(statut) ? DELAI_PAUSE_MS : DELAI_JEU_MS;

const jourDecale = (maintenant, jours) => new Date(maintenant + jours * JOUR).toISOString().slice(0, 10);

// Saison de l'API : 2026 désigne la saison 2026/2027, qui commence en été.
const saisonDe = (maintenant) => {
  const date = new Date(maintenant);
  return date.getUTCMonth() >= 6 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
};

// Match tel que le suivi le garde : les scores sont exprimés du point de vue du PSG.
function normaliser(fixture) {
  const domicile = fixture.teams?.home?.id === PSG_ID;
  const buts = fixture.goals ?? {};
  return {
    id: fixture.fixture.id,
    coup: fixture.fixture.timestamp * 1000,
    statut: fixture.fixture.status?.short ?? "NS",
    elapsed: fixture.fixture.status?.elapsed ?? null,
    extra: fixture.fixture.status?.extra ?? null,
    adversaire: domicile ? fixture.teams.away.name : fixture.teams.home.name,
    butsPSG: (domicile ? buts.home : buts.away) ?? 0,
    butsAdv: (domicile ? buts.away : buts.home) ?? 0,
  };
}

// Match à suivre : le plus proche parmi ceux qui ne sont ni terminés, ni annulés, ni trop anciens.
function choisirMatch(matchs, maintenant, termines) {
  return (
    matchs
      .filter((m) => !termines.has(m.id))
      .filter((m) => !FIN.includes(m.statut) && !ANNULE.includes(m.statut))
      .filter((m) => m.coup > maintenant - FENETRE_MAX_MS)
      .sort((a, b) => a.coup - b.coup)[0] ?? null
  );
}

const heureParis = (timestamp) =>
  new Date(timestamp).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

// Minute affichée : celle de la dernière réponse de l'API, avancée localement entre deux appels.
function minuteAffichee(c, maintenant) {
  const reference = c.elapsed ?? 0;
  const ecoulee = typeof c.recuLe === "number" ? Math.floor((maintenant - c.recuLe) / MINUTE) : 0;
  const finTemps = FIN_TEMPS[c.statut] ?? reference;
  const plafond = Math.max(reference, finTemps + (c.extra ?? 0));
  const minute = Math.min(reference + ecoulee, plafond);
  if ((c.statut === "1H" || c.statut === "2H") && minute > finTemps) return `${finTemps}+${minute - finTemps}'`;
  return `${minute}'`;
}

// Texte de l'activité selon l'état du match.
function libelleActivite(c, maintenant) {
  if (AVANT.includes(c.statut)) return `⏳丨PSG - ${c.adversaire} · ${heureParis(c.coup)}`;
  const score = `PSG ${c.butsPSG} - ${c.butsAdv} ${c.adversaire}`;
  if (FIN.includes(c.statut)) return `🏁丨Fin du match · ${score}`;
  if (c.statut === "HT") return `⏸️丨Mi-temps · ${score}`;
  if (c.statut === "BT") return `⏸️丨Pause · ${score}`;
  if (c.statut === "P") return `🥅丨Tirs au but · ${score}`;
  if (INTERROMPU.includes(c.statut)) return `⚠️丨Match interrompu · ${score}`;
  return `⚽丨${score} (${minuteAffichee(c, maintenant)})`;
}

// Appel de l'API : renvoie la liste des matchs et le nombre d'appels restant pour la journée.
async function appelerApi(cle, params) {
  // Chargé à l'appel : le calcul du suivi reste utilisable sans cette dépendance réseau (tests).
  const axios = require("axios");
  const res = await axios.get(URL_FIXTURES, {
    headers: { "x-apisports-key": cle },
    params,
    timeout: 10_000,
  });
  const erreurs = res.data?.errors;
  // L'offre gratuite n'ouvre que certaines saisons : la saison demandée est alors refusée par un champ « plan ».
  if (erreurs && !Array.isArray(erreurs) && erreurs.plan) {
    throw Object.assign(new Error(erreurs.plan), { refusPlan: true });
  }
  const nombreErreurs = Array.isArray(erreurs) ? erreurs.length : Object.keys(erreurs ?? {}).length;
  if (nombreErreurs > 0) throw new Error(JSON.stringify(erreurs));
  const restant = parseInt(res.headers?.["x-ratelimit-requests-remaining"], 10);
  return { liste: res.data?.response ?? [], restant: Number.isFinite(restant) ? restant : null };
}

// Le suivi reçoit ses dépendances (appel API, activité, horloge) : il peut ainsi être testé sans réseau.
function creerSuivi({ appeler, afficher, effacer, horloge = () => Date.now() }) {
  const etat = {
    matchs: null, // calendrier lu à la dernière relecture
    calendrierProchainLe: 0, // date à partir de laquelle le calendrier est relu
    courant: null, // match suivi en ce moment
    termines: new Set(), // matchs terminés, annulés ou abandonnés : on ne les suit plus
    texteAffiche: null,
    enCours: false,
    jour: null,
    appelsJour: 0,
    quotaRestant: null, // x-ratelimit-requests-remaining, lu dans la dernière réponse
  };

  function quotaDisponible(maintenant) {
    const jour = new Date(maintenant).toISOString().slice(0, 10);
    if (etat.jour !== jour) {
      etat.jour = jour;
      etat.appelsJour = 0;
      etat.quotaRestant = null;
    }
    if (etat.appelsJour >= QUOTA_JOUR_MAX) return false;
    return etat.quotaRestant === null || etat.quotaRestant > QUOTA_RESERVE;
  }

  async function appelerQuota(params) {
    etat.appelsJour++;
    const { liste, restant } = await appeler(params);
    if (restant !== null) etat.quotaRestant = restant;
    return liste;
  }

  async function lireCalendrier(maintenant) {
    etat.calendrierProchainLe = maintenant + NOUVEL_ESSAI_CALENDRIER_MS;
    if (!quotaDisponible(maintenant)) return;
    try {
      const liste = await appelerQuota({
        team: PSG_ID,
        season: saisonDe(maintenant),
        from: jourDecale(maintenant, -1),
        to: jourDecale(maintenant, 30),
      });
      etat.matchs = liste.map(normaliser);
      etat.calendrierProchainLe = maintenant + RELECTURE_CALENDRIER_MS;
    } catch (erreur) {
      if (erreur.refusPlan) {
        // Chaque essai compte dans le quota : inutile de réessayer avant le lendemain.
        etat.calendrierProchainLe = maintenant + RELECTURE_CALENDRIER_MS;
        console.error(`[FOOTBALL] Saison ${saisonDe(maintenant)} absente de l'offre de l'API (${erreur.message}). Nouvel essai demain.`);
        return;
      }
      console.error(`[FOOTBALL] Calendrier impossible : ${erreur.message}`);
    }
  }

  function fermer(id) {
    etat.termines.add(id);
    etat.courant = null;
  }

  async function interroger(c, maintenant) {
    if (!quotaDisponible(maintenant)) {
      c.prochainAppelLe = maintenant + DELAI_JEU_MS;
      return;
    }
    try {
      const [fixture] = await appelerQuota({ id: c.id });
      if (!fixture) {
        c.prochainAppelLe = maintenant + DELAI_JEU_MS;
        return;
      }
      Object.assign(c, normaliser(fixture), { recuLe: maintenant });
      if (FIN.includes(c.statut)) {
        c.termineLe = maintenant;
        return;
      }
      if (ANNULE.includes(c.statut)) {
        fermer(c.id);
        return;
      }
      const retarde = AVANT.includes(c.statut) && maintenant > c.coup + RETARD_COUP_ENVOI_MS;
      c.prochainAppelLe = maintenant + (retarde ? DELAI_RETARD_MS : delaiSelonStatut(c.statut));
    } catch (erreur) {
      c.prochainAppelLe = maintenant + DELAI_JEU_MS;
      console.error(`[FOOTBALL] Appel impossible : ${erreur.message}`);
    }
  }

  async function suivre(c, maintenant) {
    if (c.termineLe !== null) {
      if (maintenant >= c.termineLe + AFFICHAGE_FIN_MS) fermer(c.id);
      return;
    }
    if (maintenant > c.coup + FENETRE_MAX_MS) {
      fermer(c.id);
      return;
    }
    if (maintenant >= c.prochainAppelLe) await interroger(c, maintenant);
  }

  function afficherSiChange(texte) {
    if (texte === etat.texteAffiche) return;
    etat.texteAffiche = texte;
    afficher(texte);
  }

  async function passage() {
    if (etat.enCours) return;
    etat.enCours = true;
    try {
      const maintenant = horloge();
      if (maintenant >= etat.calendrierProchainLe) await lireCalendrier(maintenant);

      if (!etat.courant && etat.matchs) {
        const choisi = choisirMatch(etat.matchs, maintenant, etat.termines);
        if (choisi && maintenant >= choisi.coup - AVANT_COUP_MS) {
          etat.courant = {
            ...choisi,
            prochainAppelLe: Math.max(choisi.coup, maintenant),
            recuLe: null,
            termineLe: null,
          };
        }
      }

      if (etat.courant) await suivre(etat.courant, maintenant);

      if (etat.courant) {
        afficherSiChange(libelleActivite(etat.courant, maintenant));
      } else if (etat.texteAffiche !== null) {
        etat.texteAffiche = null;
        effacer();
      }
    } finally {
      etat.enCours = false;
    }
  }

  return { passage, etat };
}

// Lancement au démarrage du bot : un contrôle chaque minute, sans appel à l'API hors match.
function demarrerFootball(bot, cle) {
  if (!cle) {
    console.warn("[FOOTBALL] Clé API absente : suivi du match désactivé.");
    return;
  }
  const suivi = creerSuivi({
    appeler: (params) => appelerApi(cle, params),
    afficher: (texte) => afficherActiviteMatch(bot, texte),
    effacer: () => effacerActiviteMatch(bot),
  });
  const controler = () => suivi.passage().catch((erreur) => console.error("[FOOTBALL] Contrôle impossible :", erreur));
  controler();
  setInterval(controler, PERIODE_CONTROLE_MS);
}

module.exports = {
  demarrerFootball,
  appelerApi,
  creerSuivi,
  choisirMatch,
  normaliser,
  libelleActivite,
  minuteAffichee,
  delaiSelonStatut,
  PSG_ID,
};
