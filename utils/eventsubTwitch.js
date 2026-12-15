// EventSub WebSocket Twitch. Désactivé par défaut : il ne démarre que si config.twitch.eventsub vaut true.
//
// Twitch envoie une notification « stream.online » dès qu'un streamer suivi passe en direct. Le bot fait seulement une
// chose avec : demander un passage tout de suite, au lieu d'attendre le suivant (60 s). Le polling reste la référence, il
// couvre tous les streamers. Sans ce module, rien ne change.
//
// Contraintes Twitch (docs EventSub) :
// - WebSocket : jeton utilisateur seulement, jamais de jeton d'application. Le jeton vient du code d'appareil
//   (scripts/autoriser-twitch-eventsub.js). Son refresh_token change à chaque usage : le nouveau est enregistré avant
//   d'être utilisé.
// - Coût : stream.online coûte 1 pour un streamer qui n'a pas autorisé l'app, et le total est plafonné à 10 par jeton.
//   Au-delà, Twitch refuse la souscription : le streamer reste suivi par le polling.
// - Un abonnement vit dans une session WebSocket. Une coupure le désactive : il faut le recréer dans la nouvelle session.
//   Une demande de reconnexion (session_reconnect) garde les abonnements.
// - Après le message de bienvenue, la première souscription doit partir dans les 10 s. Le jeton et les identifiants sont
//   donc prêts avant la connexion.

const URL_WEBSOCKET = "wss://eventsub.wss.twitch.tv/ws";
const URL_ABONNEMENTS = "https://api.twitch.tv/helix/eventsub/subscriptions";
const URL_UTILISATEURS = "https://api.twitch.tv/helix/users";
const URL_JETON = "https://id.twitch.tv/oauth2/token";
const URL_CODE_APPAREIL = "https://id.twitch.tv/oauth2/device";
const TYPE_CODE_APPAREIL = "urn:ietf:params:oauth:grant-type:device_code";
const ENTETES_FORMULAIRE = { "Content-Type": "application/x-www-form-urlencoded" };

const TYPE_ABONNEMENT = "stream.online";
const COUT_STREAM_ONLINE = 1;
const COUT_MAX_PAR_DEFAUT = 10;
const UTILISATEURS_PAR_REQUETE = 100;
const KEEPALIVE_PAR_DEFAUT_S = 10;
const MARGE_CHIEN_MS = 1000;
const DELAI_BIENVENUE_MS = 15 * 1000;
const DELAI_RECONNEXION_MIN_MS = 1000;
const DELAI_RECONNEXION_MAX_MS = 60 * 1000;
const MARGE_JETON_MS = 5 * 60 * 1000;
const PERIODE_SYNCHRO_MS = 10 * 60 * 1000;

// Lit un message WebSocket. Un message illisible ou d'un type inconnu est seulement ignoré.
function interpreterMessage(texte) {
  let message;
  try {
    message = JSON.parse(texte);
  } catch {
    return { type: "invalide" };
  }
  const meta = message?.metadata ?? {};
  const payload = message?.payload ?? {};
  switch (meta.message_type) {
    case "session_welcome":
      return {
        type: "bienvenue",
        sessionId: payload.session?.id ?? null,
        keepaliveSecondes: payload.session?.keepalive_timeout_seconds ?? KEEPALIVE_PAR_DEFAUT_S,
      };
    case "session_keepalive":
      return { type: "maintien" };
    case "notification":
      return { type: "notification", typeAbonnement: meta.subscription_type ?? null, evenement: payload.event ?? {} };
    case "session_reconnect":
      return { type: "reconnexion", url: payload.session?.reconnect_url ?? null };
    case "revocation":
      return {
        type: "revocation",
        typeAbonnement: payload.subscription?.type ?? null,
        statut: payload.subscription?.status ?? null,
        idUtilisateur: payload.subscription?.condition?.broadcaster_user_id ?? null,
      };
    default:
      return { type: "inconnu" };
  }
}

function corpsAbonnement(idUtilisateur, sessionId) {
  return {
    type: TYPE_ABONNEMENT,
    version: "1",
    condition: { broadcaster_user_id: String(idUtilisateur) },
    transport: { method: "websocket", session_id: sessionId },
  };
}

// 1 s, 2 s, 4 s… plafonné à 60 s.
function delaiReconnexion(essais) {
  return Math.min(DELAI_RECONNEXION_MIN_MS * 2 ** essais, DELAI_RECONNEXION_MAX_MS);
}

// Un abonnement de plus tient-il sous le plafond ? Le coût total est relu dans chaque réponse de Twitch.
function peutAjouterAbonnement(coutTotal, coutMax) {
  return coutTotal + COUT_STREAM_ONLINE <= coutMax;
}

// Logins sans doublon, en minuscules et triés : l'ordre ne dépend ni de la base ni de l'ordre d'insertion.
function loginsUniques(logins) {
  const propres = (logins ?? []).map((login) => String(login ?? "").trim().toLowerCase()).filter(Boolean);
  return [...new Set(propres)].sort();
}

// Le refresh_token est refusé (révoqué, expiré ou déjà utilisé) : seul un nouveau passage par le code d'appareil répare.
class ErreurAutorisation extends Error {
  constructor(message) {
    super(message);
    this.name = "ErreurAutorisation";
  }
}

// Autorisation une fois, par le code d'appareil. Renvoie le refresh_token à enregistrer. `afficher` reçoit l'adresse et le
// code à saisir ; le device_code, lui, n'est jamais affiché.
async function autoriserParAppareil({
  clientId,
  requete,
  afficher,
  attendre = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maintenant = () => Date.now(),
}) {
  const code = await requete(URL_CODE_APPAREIL, {
    methode: "POST",
    headers: ENTETES_FORMULAIRE,
    corps: new URLSearchParams({ client_id: clientId, scopes: "" }).toString(),
  });
  afficher(`Ouvre ${code.verification_uri} et saisis le code ${code.user_code} (valable ${Math.round(code.expires_in / 60)} min).`);

  const fin = maintenant() + code.expires_in * 1000;
  let intervalleMs = (code.interval ?? 5) * 1000;
  while (maintenant() < fin) {
    await attendre(intervalleMs);
    try {
      const jeton = await requete(URL_JETON, {
        methode: "POST",
        headers: ENTETES_FORMULAIRE,
        corps: new URLSearchParams({
          client_id: clientId,
          scopes: "",
          device_code: code.device_code,
          grant_type: TYPE_CODE_APPAREIL,
        }).toString(),
      });
      if (!jeton?.refresh_token) throw new Error("Twitch n'a pas renvoyé de refresh_token");
      return jeton.refresh_token;
    } catch (erreur) {
      const motif = erreur?.response?.data?.message;
      if (motif === "authorization_pending") continue;
      if (motif === "slow_down") {
        intervalleMs += 5000;
        continue;
      }
      throw erreur;
    }
  }
  throw new Error("le code a expiré avant l'autorisation : relance le script");
}

// Le gestionnaire de la connexion EventSub. Toutes les dépendances sont passées en paramètre (requête HTTP, jetons en base,
// liste des streamers, minuteur, WebSocket) : les tests les remplacent sans réseau ni base.
//   requete(url, { methode, headers, corps, params }) → corps JSON ; lève une erreur avec err.response.status (requeteJson).
//   jetons : { lire() → refresh_token ou null, enregistrer(refresh_token) }.
//   loginsSuivis() → logins de tous les streamers suivis, tous serveurs confondus.
//   signal() : appelé à chaque stream.online (il lance un passage).
function creerGestionnaireEventSub({
  clientId,
  clientSecret,
  requete,
  jetons,
  loginsSuivis,
  signal,
  WebSocketClasse = globalThis.WebSocket,
  minuteur = { planifier: (fn, ms) => setTimeout(fn, ms), annuler: (handle) => clearTimeout(handle) },
  journal = { info: (...args) => console.log(...args), erreur: (...args) => console.error(...args) },
}) {
  let arrete = true;
  let jetonAccess = null; // { valeur, expireA } : le jeton d'accès courant
  let renouvellement = null; // rafraîchissement en cours : un seul à la fois
  let refreshCourant = null; // refresh_token obtenu mais non enregistré en base (échec d'écriture)
  const idsParLogin = new Map(); // login → id Twitch, ou null si le compte n'existe pas
  const actifs = new Map(); // id Twitch → id d'abonnement, pour la session courante
  const ecartes = new Set(); // id Twitch refusés ou révoqués : pas de nouvel essai avant le redémarrage
  let coutTotal = 0;
  let coutMax = COUT_MAX_PAR_DEFAUT;
  let socket = null; // session établie (après le message de bienvenue)
  let sessionId = null;
  let keepaliveMs = KEEPALIVE_PAR_DEFAUT_S * 1000;
  let attente = null; // socket qui attend sa bienvenue : nouvelle session, ou reconnexion demandée par Twitch
  let attenteEstReconnexion = false;
  let chien = null; // délai de silence : la session est relancée si rien n'arrive
  let delaiBienvenue = null;
  let reconnexion = null; // nouvelle tentative programmée
  let synchro = null;
  let essais = 0;

  const entetes = (jeton) => ({ "Client-Id": clientId, Authorization: `Bearer ${jeton}` });

  function signalerErreur(erreur, contexte) {
    if (erreur instanceof ErreurAutorisation) {
      arreter(`${erreur.message} (relance scripts/autoriser-twitch-eventsub.js)`);
      return;
    }
    journal.erreur(`[EVENTSUB] ${contexte} :`, erreur?.message ?? erreur);
  }

  // --- Jeton d'accès ---

  async function obtenirJeton() {
    if (jetonAccess && Date.now() < jetonAccess.expireA - MARGE_JETON_MS) return jetonAccess.valeur;
    renouvellement ??= rafraichirJeton().finally(() => {
      renouvellement = null;
    });
    return renouvellement;
  }

  async function rafraichirJeton() {
    const refreshEnvoye = refreshCourant ?? (await jetons.lire());
    if (!refreshEnvoye) throw new ErreurAutorisation("aucun jeton utilisateur Twitch enregistré");
    let reponse;
    try {
      reponse = await requete(URL_JETON, {
        methode: "POST",
        headers: ENTETES_FORMULAIRE,
        corps: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "refresh_token",
          refresh_token: refreshEnvoye,
        }).toString(),
      });
    } catch (erreur) {
      const statut = erreur?.response?.status;
      if (statut === 400 || statut === 401) throw new ErreurAutorisation(`Twitch refuse le jeton (${statut})`);
      throw erreur;
    }
    if (!reponse?.access_token || !reponse?.refresh_token) throw new Error("réponse de rafraîchissement incomplète");
    // Le refresh_token change à chaque usage : le nouveau est enregistré tout de suite. Si l'écriture échoue, il reste en
    // mémoire pour le prochain rafraîchissement.
    refreshCourant = reponse.refresh_token;
    try {
      await jetons.enregistrer(reponse.refresh_token);
      refreshCourant = null;
    } catch (erreur) {
      journal.erreur(
        "[EVENTSUB] jeton non enregistré en base :",
        erreur?.message ?? erreur,
        "(le jeton reste utilisable en mémoire ; après un redémarrage, relance le script)",
      );
    }
    jetonAccess = { valeur: reponse.access_token, expireA: Date.now() + Number(reponse.expires_in ?? 0) * 1000 };
    return jetonAccess.valeur;
  }

  // Exécute une requête avec le jeton. Si Twitch répond 401, le jeton est renouvelé et la requête refaite une fois.
  async function avecJeton(action) {
    try {
      return await action(await obtenirJeton());
    } catch (erreur) {
      if (erreur?.response?.status !== 401) throw erreur;
      jetonAccess = null;
      return action(await obtenirJeton());
    }
  }

  // --- Identifiants des streamers ---

  async function resoudreIdentifiants(logins) {
    const manquants = logins.filter((login) => !idsParLogin.has(login));
    for (let i = 0; i < manquants.length; i += UTILISATEURS_PAR_REQUETE) {
      const lot = manquants.slice(i, i + UTILISATEURS_PAR_REQUETE);
      const url = new URL(URL_UTILISATEURS);
      for (const login of lot) url.searchParams.append("login", login);
      const corps = await avecJeton((jeton) => requete(url.toString(), { headers: entetes(jeton) }));
      const trouves = new Map(
        (corps?.data ?? []).map((utilisateur) => [String(utilisateur.login).toLowerCase(), String(utilisateur.id)]),
      );
      for (const login of lot) {
        idsParLogin.set(login, trouves.get(login) ?? null);
        if (!trouves.has(login)) journal.info(`[EVENTSUB] ${login} : compte introuvable sur Twitch, suivi par le polling seul.`);
      }
    }
  }

  // Souscrit au direct de chaque streamer suivi qui n'a pas encore d'abonnement, dans la limite du coût Twitch.
  // Sans effet de bord hors des abonnements : appelé à chaque bienvenue et à chaque synchronisation.
  async function souscrireTout() {
    if (!socket || sessionId === null) return;
    const session = sessionId;
    const logins = loginsUniques(await loginsSuivis());
    await resoudreIdentifiants(logins);
    for (const login of logins) {
      const id = idsParLogin.get(login);
      if (!id || actifs.has(id) || ecartes.has(id)) continue;
      if (!peutAjouterAbonnement(coutTotal, coutMax)) {
        journal.info(`[EVENTSUB] plafond de coût Twitch atteint (${coutTotal}/${coutMax}) : ${login} reste suivi par le polling.`);
        return;
      }
      try {
        const reponse = await avecJeton((jeton) => requete(URL_ABONNEMENTS, {
          methode: "POST",
          headers: { ...entetes(jeton), "Content-Type": "application/json" },
          corps: JSON.stringify(corpsAbonnement(id, session)),
        }));
        if (sessionId !== session) return; // une nouvelle session a commencé pendant la requête
        actifs.set(id, reponse?.data?.[0]?.id ?? "");
        coutTotal = Number(reponse?.total_cost ?? coutTotal + COUT_STREAM_ONLINE);
        coutMax = Number(reponse?.max_total_cost ?? coutMax);
      } catch (erreur) {
        if (erreur instanceof ErreurAutorisation) throw erreur;
        const statut = erreur?.response?.status;
        if (statut === undefined || statut === 429 || statut >= 500) {
          // Réseau, limite de débit ou panne de Twitch : on réessaie au prochain passage.
          journal.erreur(`[EVENTSUB] souscription ${login} : ${statut ?? erreur?.code ?? erreur.message}, nouvel essai plus tard`);
          return;
        }
        // Refus définitif pour ce streamer : pas de nouvel essai avant le redémarrage.
        ecartes.add(id);
        journal.erreur(`[EVENTSUB] souscription ${login} refusée par Twitch (${statut}) :`, erreur.response?.data?.message ?? "");
      }
    }
  }

  // --- Sessions WebSocket ---

  function connecter(url) {
    const ws = new WebSocketClasse(url);
    ws.addEventListener("message", (evenement) => traiter(ws, evenement.data));
    ws.addEventListener("close", () => fermee(ws));
    ws.addEventListener("error", () => journal.erreur("[EVENTSUB] erreur WebSocket"));
    return ws;
  }

  function mettreEnAttente(ws, estReconnexion) {
    attente = ws;
    attenteEstReconnexion = estReconnexion;
    annulerDelaiBienvenue();
    delaiBienvenue = minuteur.planifier(() => {
      delaiBienvenue = null;
      if (attente === ws) {
        journal.erreur("[EVENTSUB] pas de message de bienvenue dans le délai : nouvel essai");
        ws.close();
      }
    }, DELAI_BIENVENUE_MS);
  }

  function annulerDelaiBienvenue() {
    if (delaiBienvenue !== null) {
      minuteur.annuler(delaiBienvenue);
      delaiBienvenue = null;
    }
  }

  // Ouvre une session. Le jeton et les identifiants sont prêts avant la connexion, pour tenir le délai de 10 s.
  async function ouvrirSession() {
    if (arrete || attente || socket) return;
    try {
      const logins = loginsUniques(await loginsSuivis());
      if (logins.length === 0) return; // rien à suivre : la synchronisation reprendra plus tard
      await obtenirJeton();
      await resoudreIdentifiants(logins);
      if (arrete || attente || socket) return;
      mettreEnAttente(connecter(URL_WEBSOCKET), false);
    } catch (erreur) {
      signalerErreur(erreur, "ouverture");
      programmerReconnexion();
    }
  }

  function programmerReconnexion() {
    if (arrete || reconnexion !== null) return;
    const delai = delaiReconnexion(essais);
    essais += 1;
    journal.info(`[EVENTSUB] nouvelle tentative de connexion dans ${delai / 1000} s`);
    reconnexion = minuteur.planifier(() => {
      reconnexion = null;
      ouvrirSession();
    }, delai);
  }

  function armerChien() {
    annulerChien();
    const ws = socket;
    chien = minuteur.planifier(() => {
      chien = null;
      journal.erreur(`[EVENTSUB] aucun message depuis ${keepaliveMs / 1000} s : connexion relancée`);
      ws?.close();
    }, keepaliveMs + MARGE_CHIEN_MS);
  }

  function annulerChien() {
    if (chien !== null) {
      minuteur.annuler(chien);
      chien = null;
    }
  }

  function traiter(ws, texte) {
    const message = interpreterMessage(texte);
    if (ws === attente && message.type === "bienvenue") {
      accueillir(ws, message);
      return;
    }
    if (ws !== socket) {
      // Ancienne session, pendant une reconnexion : elle reste ouverte jusqu'à la bienvenue de la nouvelle.
      if (message.type === "notification") gererNotification(message);
      return;
    }
    if (message.type === "notification") gererNotification(message);
    else if (message.type === "reconnexion") demanderReconnexion(message.url);
    else if (message.type === "revocation") gererRevocation(message);
    if (["maintien", "notification", "reconnexion", "revocation"].includes(message.type)) armerChien();
  }

  function accueillir(ws, message) {
    annulerDelaiBienvenue();
    const ancienne = socket;
    const garderAbonnements = attenteEstReconnexion && ancienne !== null;
    attente = null;
    attenteEstReconnexion = false;
    socket = ws;
    sessionId = message.sessionId;
    keepaliveMs = (message.keepaliveSecondes ?? KEEPALIVE_PAR_DEFAUT_S) * 1000;
    essais = 0;
    if (garderAbonnements) {
      // Les abonnements suivent la reconnexion : l'ancienne session ne se ferme qu'ici, la nouvelle étant prête.
      ancienne.close(1000);
    } else {
      // Nouvelle session : Twitch a désactivé les abonnements de la précédente.
      actifs.clear();
      coutTotal = 0;
    }
    armerChien();
    souscrireTout().catch((erreur) => signalerErreur(erreur, "souscriptions"));
  }

  function fermee(ws) {
    if (ws === attente) {
      annulerDelaiBienvenue();
      attente = null;
      // Sans session établie, il faut repartir de zéro. Avec une session encore ouverte, rien à faire.
      if (socket === null) programmerReconnexion();
      return;
    }
    if (ws !== socket) return;
    socket = null;
    sessionId = null;
    annulerChien();
    programmerReconnexion();
  }

  function demanderReconnexion(url) {
    if (!url || attente) return;
    journal.info("[EVENTSUB] Twitch demande une reconnexion : nouvelle session ouverte");
    try {
      mettreEnAttente(connecter(url), true);
    } catch (erreur) {
      journal.erreur("[EVENTSUB] reconnexion demandée en échec :", erreur?.message ?? erreur);
    }
  }

  function gererNotification(message) {
    if (message.typeAbonnement !== TYPE_ABONNEMENT) return;
    journal.info(`[EVENTSUB] direct détecté (${message.evenement?.broadcaster_user_login ?? "?"}) : passage demandé`);
    try {
      signal();
    } catch (erreur) {
      journal.erreur("[EVENTSUB] passage demandé en échec :", erreur?.message ?? erreur);
    }
  }

  function gererRevocation(message) {
    if (message.idUtilisateur) {
      const id = String(message.idUtilisateur);
      actifs.delete(id);
      ecartes.add(id);
    }
    journal.erreur(`[EVENTSUB] abonnement ${message.typeAbonnement ?? "inconnu"} révoqué par Twitch (${message.statut ?? "?"})`);
  }

  // Une synchronisation toutes les 10 min : elle ajoute les nouveaux streamers, et relance la session si elle est tombée.
  function planifierSynchro() {
    synchro = minuteur.planifier(async () => {
      synchro = null;
      try {
        if (!socket && !attente && reconnexion === null) await ouvrirSession();
        else await souscrireTout();
      } catch (erreur) {
        signalerErreur(erreur, "synchronisation");
      }
      if (!arrete) planifierSynchro();
    }, PERIODE_SYNCHRO_MS);
  }

  // --- Cycle de vie ---

  async function demarrer() {
    if (!arrete) return;
    arrete = false;
    planifierSynchro();
    await ouvrirSession();
  }

  function arreter(raison) {
    if (arrete) return;
    arrete = true;
    journal.erreur(`[EVENTSUB] arrêt : ${raison}`);
    annulerChien();
    annulerDelaiBienvenue();
    for (const handle of [reconnexion, synchro]) {
      if (handle !== null) minuteur.annuler(handle);
    }
    reconnexion = null;
    synchro = null;
    const ouvertes = [socket, attente];
    socket = null;
    attente = null;
    sessionId = null;
    for (const ws of ouvertes) ws?.close(1000);
  }

  return {
    demarrer,
    arreter: () => arreter("arrêt demandé"),
    etat: () => ({ arrete, connecte: socket !== null, abonnements: actifs.size, coutTotal, coutMax }),
  };
}

module.exports = {
  URL_WEBSOCKET,
  URL_ABONNEMENTS,
  URL_UTILISATEURS,
  URL_JETON,
  URL_CODE_APPAREIL,
  COUT_MAX_PAR_DEFAUT,
  PERIODE_SYNCHRO_MS,
  DELAI_BIENVENUE_MS,
  interpreterMessage,
  corpsAbonnement,
  delaiReconnexion,
  peutAjouterAbonnement,
  loginsUniques,
  ErreurAutorisation,
  autoriserParAppareil,
  creerGestionnaireEventSub,
};
