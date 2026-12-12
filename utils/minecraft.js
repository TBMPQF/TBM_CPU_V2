// Salon Minecraft : affiche le nombre de joueurs connectés, par exemple « 丨MINECRAFT丨 3 / 20 ».
//
// Un seul minuteur, relancé à la fin de chaque passage : deux passages ne se chevauchent jamais et rien ne
// s'empile. L'ancienne version lançait un passage par minute ; quand l'API tombait, chaque passage ouvrait sa
// propre chaîne de relances, et des dizaines de chaînes tournaient en parallèle.
// - L'API mcsrvstat.us garde sa réponse en cache pendant cinq minutes : l'interroger plus souvent ne donne pas
//   de donnée plus fraîche. Les passages ont donc lieu toutes les INTERVALLE_MS, qui est aussi la cadence de
//   renommage (Discord limite les renommages à deux par dix minutes et par salon).
// - Une panne de l'API ne touche pas au nom du salon : on garde la dernière valeur connue. Le nom ne passe à
//   « OFFLINE » que lorsque l'API répond clairement que le serveur est hors ligne.
// - Les échecs espacent les tentatives : 1, 2, 4 puis 5 minutes. Après MAX_ECHECS_AVANT_PAUSE échecs d'affilée,
//   pause : une tentative toutes les PAUSE_MS. Les messages du journal ne sont écrits qu'à l'entrée en pause, au
//   changement de nature de l'erreur et au retour à la normale.
// - Un renommage refusé par Discord ne compte pas comme un échec de l'API. Le passage suivant recalcule le nom.
// - L'API exige un User-Agent : on envoie un nom générique, sans aucune information personnelle.

const { ChannelType } = require("discord.js");
const { renommerSiChange } = require("./renommage");

const PREFIXE = "丨MINECRAFT丨";
const USER_AGENT = "salon-minecraft-discord/1.0";
const TIMEOUT_REQUETE_MS = 10 * 1000;
const INTERVALLE_MS = 5 * 60 * 1000;
const CADENCE_RENOMMAGE_MS = INTERVALLE_MS;
const DELAI_PREMIER_PASSAGE_MS = 30 * 1000;
const DELAI_BASE_REPRISE_MS = 60 * 1000;
const MAX_ECHECS_AVANT_PAUSE = 5;
const PAUSE_MS = 30 * 60 * 1000;

// Délai avant le passage suivant, après un échec : 1, 2, 4 puis 5 minutes ; pause à partir du cinquième échec.
function delaiApresEchec(echecs) {
  if (echecs >= MAX_ECHECS_AVANT_PAUSE) return PAUSE_MS;
  return Math.min(DELAI_BASE_REPRISE_MS * 2 ** (echecs - 1), INTERVALLE_MS);
}

// Nature d'une erreur, pour les messages du journal : délai dépassé, réponse HTTP, erreur réseau, réponse inattendue.
function classerErreur(erreur) {
  if (erreur?.name === "TimeoutError" || erreur?.name === "AbortError") return "TIMEOUT";
  if (erreur?.code === "REPONSE_INVALIDE") return "REPONSE_INVALIDE";
  if (typeof erreur?.message === "string" && erreur.message.startsWith("HTTP_")) return erreur.message;
  const code = erreur?.cause?.code ?? erreur?.code;
  return code ? String(code) : "INCONNUE";
}

// Lit la réponse de l'API. Une réponse qui ne dit pas clairement « en ligne » ou « hors ligne » est une erreur :
// on ne passe jamais à « OFFLINE » sur une réponse inattendue.
function lireStatut(donnees) {
  if (donnees?.online === true) {
    return { enLigne: true, joueurs: donnees.players?.online ?? 0, max: donnees.players?.max ?? "?" };
  }
  if (donnees?.online === false) return { enLigne: false };
  const erreur = new Error("Réponse inattendue de l'API");
  erreur.code = "REPONSE_INVALIDE";
  throw erreur;
}

function construireNom(statut) {
  return statut.enLigne ? `${PREFIXE} ${statut.joueurs} / ${statut.max}` : `${PREFIXE} OFFLINE`;
}

// Le renommage est-il permis ? Rien à faire si le nom est déjà bon ; sinon au plus une fois par cadence.
function renommageAutorise({ nomActuel, nouveauNom, dernierMs, maintenantMs }) {
  if (nomActuel === nouveauNom) return false;
  return dernierMs === null || maintenantMs - dernierMs >= CADENCE_RENOMMAGE_MS;
}

async function interroger(domaine, fetchImpl) {
  const reponse = await fetchImpl(`https://api.mcsrvstat.us/3/${domaine}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_REQUETE_MS),
  });
  if (!reponse.ok) throw new Error(`HTTP_${reponse.status}`);
  let donnees = null;
  try {
    donnees = await reponse.json();
  } catch {
    // Corps illisible : lireStatut le signale comme réponse inattendue.
  }
  return lireStatut(donnees);
}

function trouverCategorie(serveur) {
  return serveur?.channels?.cache?.find((salon) =>
    salon.type === ChannelType.GuildCategory && salon.name.startsWith(PREFIXE)
  ) ?? null;
}

// Crée un suivi. Le réseau, le renommage, les minuteries, l'horloge et le journal sont des paramètres :
// les tests les remplacent, la production garde les valeurs par défaut.
function creerSuiviMinecraft({
  domaine,
  obtenirServeur,
  fetchImpl = globalThis.fetch,
  renommer = renommerSiChange,
  planifier = setTimeout,
  annuler = clearTimeout,
  maintenantMs = () => Date.now(),
  journal = console,
}) {
  let echecs = 0;
  let typeErreur = null; // nature du dernier échec, pour ne pas répéter le même message
  let dernierStatut = null;
  let dernierRenommageMs = null;
  let minuterie = null;
  let demarre = false;
  let arrete = false;

  function programmer(delai) {
    if (arrete) return;
    minuterie = planifier(passage, delai);
  }

  // Un passage : lecture de l'API, puis renommage si besoin. Retourne le délai avant le passage suivant.
  async function unPassage() {
    const categorie = trouverCategorie(obtenirServeur());
    if (!categorie) return INTERVALLE_MS; // pas de salon : aucun appel à l'API

    let statut;
    try {
      statut = await interroger(domaine, fetchImpl);
    } catch (erreur) {
      return traiterEchec(erreur);
    }

    if (echecs > 0) journal.log("[MINECRAFT] API de nouveau accessible, rythme normal rétabli.");
    echecs = 0;
    typeErreur = null;
    dernierStatut = statut;

    const nouveauNom = construireNom(statut);
    const maintenant = maintenantMs();
    if (renommageAutorise({ nomActuel: categorie.name, nouveauNom, dernierMs: dernierRenommageMs, maintenantMs: maintenant })) {
      dernierRenommageMs = maintenant;
      try {
        await renommer(categorie, nouveauNom);
      } catch (erreur) {
        journal.warn("[MINECRAFT] Renommage impossible :", erreur?.message ?? erreur);
      }
    }
    return INTERVALLE_MS;
  }

  function traiterEchec(erreur) {
    const type = classerErreur(erreur);
    echecs++;
    const delai = delaiApresEchec(echecs);
    if (echecs === MAX_ECHECS_AVANT_PAUSE) {
      journal.warn(`[MINECRAFT] ${echecs} échecs d'affilée (${type}) : pause, une tentative toutes les ${PAUSE_MS / 60000} min.`);
    } else if (echecs === 1 || type !== typeErreur) {
      journal.warn(`[MINECRAFT] Interrogation impossible (${type}), nouvel essai dans ${delai / 60000} min.`);
    }
    typeErreur = type;
    return delai;
  }

  async function passage() {
    minuterie = null;
    let delai = INTERVALLE_MS;
    try {
      delai = await unPassage();
    } catch (erreur) {
      journal.error("[MINECRAFT] Passage interrompu :", erreur?.message ?? erreur);
    }
    programmer(delai);
  }

  return {
    // Premier passage peu après le démarrage, le temps que le cache de Discord se remplisse.
    demarrer() {
      if (demarre || arrete) return;
      demarre = true;
      minuterie = planifier(passage, DELAI_PREMIER_PASSAGE_MS);
    },
    arreter() {
      arrete = true;
      if (minuterie !== null) annuler(minuterie);
      minuterie = null;
    },
    etat: () => ({ echecs, enPause: echecs >= MAX_ECHECS_AVANT_PAUSE, dernierStatut }),
  };
}

let suivi = null;

// Lancé une fois par ready.js : un second appel ne crée pas un second minuteur.
function demarrerSuiviMinecraft({ domaine, obtenirServeur, journal = console }) {
  if (suivi) return suivi;
  if (!domaine) {
    journal.warn("[MINECRAFT] serveurMinecraftDOMAIN absent de config.json : suivi désactivé.");
    return null;
  }
  suivi = creerSuiviMinecraft({ domaine, obtenirServeur, journal });
  suivi.demarrer();
  return suivi;
}

// État lisible pour /sante : null tant que le suivi n'est pas lancé (domaine absent de config.json).
function etatSuiviMinecraft() {
  return suivi ? suivi.etat() : null;
}

module.exports = {
  demarrerSuiviMinecraft,
  etatSuiviMinecraft,
  creerSuiviMinecraft,
  construireNom,
  classerErreur,
  delaiApresEchec,
  lireStatut,
  renommageAutorise,
  INTERVALLE_MS,
  CADENCE_RENOMMAGE_MS,
  PAUSE_MS,
  MAX_ECHECS_AVANT_PAUSE,
  USER_AGENT,
};
