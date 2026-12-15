// EventSub WebSocket Twitch (utils/eventsubTwitch.js) : lecture des messages, coût, bienvenue et souscriptions, chien de
// garde, reconnexion demandée par Twitch, révocation, renouvellement du jeton, autorisation par code d'appareil.
// Aucun réseau ni base : le WebSocket, Twitch, la base et le temps sont remplacés par des faux.
const assert = require("assert");
const {
  URL_WEBSOCKET,
  URL_ABONNEMENTS,
  URL_UTILISATEURS,
  URL_JETON,
  URL_CODE_APPAREIL,
  COUT_MAX_PAR_DEFAUT,
  interpreterMessage,
  corpsAbonnement,
  delaiReconnexion,
  peutAjouterAbonnement,
  loginsUniques,
  autoriserParAppareil,
  creerGestionnaireEventSub,
} = require("../utils/eventsubTwitch");

const IDS = { alice: "11", bob: "22", carol: "33" };
const vider = () => new Promise((resolve) => setImmediate(resolve));
const erreurHttp = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });

// --- Faux WebSocket : le test envoie les messages et ferme la connexion comme le ferait Twitch ---
class FauxWebSocket {
  static creees = [];

  constructor(url) {
    this.url = url;
    this.ecouteurs = { message: [], close: [], error: [] };
    this.fermee = false;
    this.codeFermeture = null;
    FauxWebSocket.creees.push(this);
  }

  addEventListener(type, fonction) {
    this.ecouteurs[type].push(fonction);
  }

  close(code = 1000) {
    if (this.fermee) return;
    this.fermee = true;
    this.codeFermeture = code;
    this.emettre("close", { code });
  }

  emettre(type, evenement = {}) {
    for (const fonction of this.ecouteurs[type]) fonction(evenement);
  }

  recevoir(message) {
    this.emettre("message", { data: typeof message === "string" ? message : JSON.stringify(message) });
  }
}

const socketsCreees = () => FauxWebSocket.creees;

// Coupure côté réseau, sans fermeture demandée par le bot.
function coupureReseau(ws) {
  ws.fermee = true;
  ws.emettre("close", { code: 1006 });
}

// --- Minuteur factice : le temps n'avance que par `avancer`, et les minuteurs échus tournent dans l'ordre ---
function creerMinuteur() {
  let maintenant = 0;
  let numero = 0;
  let taches = [];
  return {
    planifier(fonction, ms) {
      numero += 1;
      taches.push({ numero, fonction, quand: maintenant + ms });
      return numero;
    },
    annuler(numeroTache) {
      taches = taches.filter((tache) => tache.numero !== numeroTache);
    },
    async avancer(ms) {
      const fin = maintenant + ms;
      for (;;) {
        taches.sort((a, b) => a.quand - b.quand || a.numero - b.numero);
        const prochaine = taches[0];
        if (!prochaine || prochaine.quand > fin) break;
        taches.shift();
        maintenant = prochaine.quand;
        await prochaine.fonction();
        await vider();
      }
      maintenant = fin;
      await vider();
    },
  };
}

// --- Messages tels que Twitch les envoie ---
const bienvenue = (sessionId, keepalive = 10) => ({
  metadata: { message_id: "m", message_type: "session_welcome", message_timestamp: "2026-01-01T00:00:00Z" },
  payload: { session: { id: sessionId, status: "connected", keepalive_timeout_seconds: keepalive, reconnect_url: null } },
});
const maintien = () => ({ metadata: { message_type: "session_keepalive" }, payload: {} });
const enDirect = (id, login) => ({
  metadata: { message_type: "notification", subscription_type: "stream.online", subscription_version: "1" },
  payload: { subscription: { type: "stream.online" }, event: { broadcaster_user_id: id, broadcaster_user_login: login } },
});
const reconnexion = (url) => ({
  metadata: { message_type: "session_reconnect" },
  payload: { session: { id: "ancienne", status: "reconnecting", keepalive_timeout_seconds: null, reconnect_url: url } },
});
const revocation = (id, statut) => ({
  metadata: { message_type: "revocation", subscription_type: "stream.online", subscription_version: "1" },
  payload: { subscription: { type: "stream.online", status: statut, condition: { broadcaster_user_id: id } } },
});

function reponseAbonnement(options, n) {
  const corps = JSON.parse(options.corps);
  return {
    data: [{ id: `sub-${n}`, type: "stream.online", condition: corps.condition }],
    total_cost: n,
    max_total_cost: COUT_MAX_PAR_DEFAUT,
  };
}

// Un gestionnaire branché sur des faux. `surRefresh`, `surAbonnement`, `surEnregistrement` remplacent le comportement par défaut.
function creerScenario({
  logins = ["Alice", "bob"],
  jetonInitial = "R1",
  surRefresh = null,
  surAbonnement = null,
  surEnregistrement = null,
} = {}) {
  FauxWebSocket.creees = [];
  const appels = [];
  const enregistres = [];
  const journal = { infos: [], erreurs: [] };
  const minuteur = creerMinuteur();
  const signaux = { nombre: 0 };
  const etat = { loginsCourants: logins, numeroRefresh: 1, numeroAbonnement: 0 };
  const jetons = {
    valeur: jetonInitial,
    lire: async () => jetons.valeur,
    enregistrer: async (valeur) => {
      if (surEnregistrement) await surEnregistrement(valeur);
      enregistres.push(valeur);
      jetons.valeur = valeur;
    },
  };
  const requete = async (url, options = {}) => {
    appels.push({ url, ...options });
    if (url === URL_JETON) {
      etat.numeroRefresh += 1;
      if (surRefresh) return surRefresh(options, etat.numeroRefresh);
      return { access_token: `acces-${etat.numeroRefresh}`, expires_in: 14400, refresh_token: `R${etat.numeroRefresh}` };
    }
    if (url.startsWith(URL_UTILISATEURS)) {
      const demandes = new URL(url).searchParams.getAll("login");
      return { data: demandes.filter((login) => IDS[login]).map((login) => ({ login, id: IDS[login] })) };
    }
    if (url === URL_ABONNEMENTS) {
      etat.numeroAbonnement += 1;
      return surAbonnement ? surAbonnement(options, etat.numeroAbonnement) : reponseAbonnement(options, etat.numeroAbonnement);
    }
    throw new Error(`URL inattendue : ${url}`);
  };
  const gestionnaire = creerGestionnaireEventSub({
    clientId: "cid",
    clientSecret: "csec",
    requete,
    jetons,
    loginsSuivis: async () => etat.loginsCourants,
    signal: () => {
      signaux.nombre += 1;
    },
    WebSocketClasse: FauxWebSocket,
    minuteur,
    journal: {
      info: (...args) => journal.infos.push(args.join(" ")),
      erreur: (...args) => journal.erreurs.push(args.join(" ")),
    },
  });
  return { gestionnaire, appels, enregistres, journal, minuteur, signaux, etat };
}

const postes = (s) => s.appels.filter((appel) => appel.url === URL_ABONNEMENTS);
const sessionDuPoste = (appel) => JSON.parse(appel.corps).transport.session_id;
const idDuPoste = (appel) => JSON.parse(appel.corps).condition.broadcaster_user_id;

// Fait vivre la session : un message de maintien toutes les 5 s, pour que le chien de garde ne la coupe pas.
async function vivre(s, ws, ms) {
  for (let ecoule = 0; ecoule < ms; ecoule += 5000) {
    ws.recevoir(maintien());
    await s.minuteur.avancer(5000);
  }
}

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

// --- Fonctions pures ---

test("messages : bienvenue, notification, reconnexion, révocation et message illisible sont lus", () => {
  assert.deepStrictEqual(interpreterMessage(JSON.stringify(bienvenue("S1", 30))), {
    type: "bienvenue", sessionId: "S1", keepaliveSecondes: 30,
  });
  assert.deepStrictEqual(interpreterMessage(JSON.stringify(maintien())), { type: "maintien" });
  assert.deepStrictEqual(interpreterMessage(JSON.stringify(enDirect("11", "alice"))), {
    type: "notification",
    typeAbonnement: "stream.online",
    evenement: { broadcaster_user_id: "11", broadcaster_user_login: "alice" },
  });
  assert.deepStrictEqual(interpreterMessage(JSON.stringify(reconnexion("wss://x.example/ws?y=1"))), {
    type: "reconnexion", url: "wss://x.example/ws?y=1",
  });
  assert.deepStrictEqual(interpreterMessage(JSON.stringify(revocation("22", "user_removed"))), {
    type: "revocation", typeAbonnement: "stream.online", statut: "user_removed", idUtilisateur: "22",
  });
  assert.strictEqual(interpreterMessage("pas du json").type, "invalide");
  assert.strictEqual(interpreterMessage(JSON.stringify({ metadata: { message_type: "autre" } })).type, "inconnu");
});

test("bienvenue sans délai de maintien : 10 s par défaut", () => {
  const message = { metadata: { message_type: "session_welcome" }, payload: { session: { id: "S" } } };
  assert.strictEqual(interpreterMessage(JSON.stringify(message)).keepaliveSecondes, 10);
});

test("souscription stream.online : corps exact, identifiant du streamer en texte", () => {
  assert.deepStrictEqual(corpsAbonnement(11, "S1"), {
    type: "stream.online",
    version: "1",
    condition: { broadcaster_user_id: "11" },
    transport: { method: "websocket", session_id: "S1" },
  });
});

test("délai de reconnexion : 1 s, puis doublé, plafonné à 60 s", () => {
  assert.strictEqual(delaiReconnexion(0), 1000);
  assert.strictEqual(delaiReconnexion(1), 2000);
  assert.strictEqual(delaiReconnexion(5), 32000);
  assert.strictEqual(delaiReconnexion(6), 60000);
  assert.strictEqual(delaiReconnexion(50), 60000);
});

test("plafond de coût : un abonnement de plus n'est accepté que s'il tient sous le maximum", () => {
  assert.strictEqual(peutAjouterAbonnement(0, 10), true);
  assert.strictEqual(peutAjouterAbonnement(9, 10), true);
  assert.strictEqual(peutAjouterAbonnement(10, 10), false);
  assert.strictEqual(peutAjouterAbonnement(1, 2), true);
  assert.strictEqual(peutAjouterAbonnement(2, 2), false);
});

test("logins : sans doublon, en minuscules, triés, vides ignorés", () => {
  assert.deepStrictEqual(loginsUniques([" Alice", "alice", "", "Bob", null]), ["alice", "bob"]);
});

// --- Autorisation par code d'appareil ---

test("autorisation par code d'appareil : le refresh_token est rendu après l'attente", async () => {
  const appels = [];
  let tentatives = 0;
  const attentes = [];
  const requete = async (url, options) => {
    appels.push({ url, corps: new URLSearchParams(options.corps) });
    if (url === URL_CODE_APPAREIL) {
      return {
        device_code: "secret-appareil-123", expires_in: 1800, interval: 5, user_code: "ABCDEFGH",
        verification_uri: "https://www.twitch.tv/activate",
      };
    }
    tentatives += 1;
    if (tentatives < 3) throw erreurHttp(400, { message: "authorization_pending" });
    return { access_token: "acces", refresh_token: "refresh-obtenu", expires_in: 14400 };
  };
  const affiches = [];
  const refresh = await autoriserParAppareil({
    clientId: "cid",
    requete,
    afficher: (texte) => affiches.push(texte),
    attendre: async (ms) => attentes.push(ms),
    maintenant: () => 0,
  });
  assert.strictEqual(refresh, "refresh-obtenu");
  assert.deepStrictEqual(attentes, [5000, 5000, 5000]);
  assert.strictEqual(appels[0].corps.get("scopes"), "");
  assert.strictEqual(appels[0].corps.get("client_id"), "cid");
  assert.strictEqual(appels[1].corps.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  assert.strictEqual(appels[1].corps.get("device_code"), "secret-appareil-123");
  assert.ok(affiches[0].includes("ABCDEFGH"), "le code à saisir est affiché");
  assert.ok(!affiches.join("\n").includes("secret-appareil-123"), "le device_code n'est jamais affiché");
});

test("autorisation par code d'appareil : code expiré sans autorisation, erreur explicite", async () => {
  let t = 0;
  const requete = async (url) => {
    if (url === URL_CODE_APPAREIL) return { device_code: "d", expires_in: 10, interval: 5, user_code: "X", verification_uri: "u" };
    throw erreurHttp(400, { message: "authorization_pending" });
  };
  await assert.rejects(
    autoriserParAppareil({ clientId: "cid", requete, afficher: () => {}, attendre: async (ms) => { t += ms; }, maintenant: () => t }),
    /expiré/,
  );
});

test("autorisation par code d'appareil : refus de Twitch remonté tel quel", async () => {
  const requete = async (url) => {
    if (url === URL_CODE_APPAREIL) return { device_code: "d", expires_in: 1800, interval: 5, user_code: "X", verification_uri: "u" };
    throw erreurHttp(400, { message: "invalid device code" });
  };
  await assert.rejects(
    autoriserParAppareil({ clientId: "cid", requete, afficher: () => {}, attendre: async () => {}, maintenant: () => 0 }),
    (erreur) => erreur.response.data.message === "invalid device code",
  );
});

// --- Gestionnaire EventSub : session, abonnements, coût, reconnexion, jeton ---

test("connexion : abonnements créés à la bienvenue, un stream.online déclenche un passage", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  assert.strictEqual(socketsCreees().length, 1);
  const [ws] = socketsCreees();
  assert.strictEqual(ws.url, URL_WEBSOCKET);
  ws.recevoir(bienvenue("S1"));
  await vider();
  assert.deepStrictEqual(postes(s).map(sessionDuPoste), ["S1", "S1"]);
  assert.deepStrictEqual(postes(s).map(idDuPoste), ["11", "22"]);
  assert.deepStrictEqual(s.enregistres, ["R2"]);
  ws.recevoir(enDirect("11", "alice"));
  assert.strictEqual(s.signaux.nombre, 1);
});

test("plafond de coût Twitch : pas plus d'abonnements que le coût maximal, le reste reste au polling", async () => {
  const s = creerScenario({
    logins: ["Alice", "bob", "carol"],
    surAbonnement: (options, n) => ({ data: [{ id: `sub-${n}` }], total_cost: n, max_total_cost: 2 }),
  });
  await s.gestionnaire.demarrer();
  socketsCreees()[0].recevoir(bienvenue("S1"));
  await vider();
  assert.strictEqual(postes(s).length, 2);
  assert.strictEqual(s.gestionnaire.etat().abonnements, 2);
  assert.ok(s.journal.infos.some((message) => message.includes("plafond")));
});

test("chien de garde : sans message pendant le délai, la session est relancée et les abonnements recréés", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  socketsCreees()[0].recevoir(bienvenue("S1", 10));
  await vider();
  await s.minuteur.avancer(11000);
  assert.strictEqual(socketsCreees()[0].fermee, true);
  await s.minuteur.avancer(1000);
  assert.strictEqual(socketsCreees().length, 2);
  socketsCreees()[1].recevoir(bienvenue("S2", 10));
  await vider();
  assert.deepStrictEqual(postes(s).map(sessionDuPoste), ["S1", "S1", "S2", "S2"]);
});

test("reconnexion demandée par Twitch : abonnements gardés, ancienne session fermée à la bienvenue", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  const ws1 = socketsCreees()[0];
  ws1.recevoir(bienvenue("S1"));
  await vider();
  const postesAvant = postes(s).length;
  const urlNouvelle = "wss://eventsub.wss.twitch.tv/ws?reconnect=1";
  ws1.recevoir(reconnexion(urlNouvelle));
  assert.strictEqual(socketsCreees().length, 2);
  assert.strictEqual(socketsCreees()[1].url, urlNouvelle);
  // Pendant la reconnexion, l'ancienne session reste ouverte : ses notifications comptent encore.
  ws1.recevoir(enDirect("11", "alice"));
  assert.strictEqual(s.signaux.nombre, 1);
  const ws2 = socketsCreees()[1];
  ws2.recevoir(bienvenue("S2"));
  await vider();
  assert.strictEqual(ws1.codeFermeture, 1000, "l'ancienne session est fermée normalement");
  assert.strictEqual(postes(s).length, postesAvant, "pas de nouvelle souscription : les abonnements suivent la reconnexion");
  // Un message encore reçu de l'ancienne session, pendant sa fermeture, reste un événement.
  ws1.recevoir(enDirect("11", "alice"));
  assert.strictEqual(s.signaux.nombre, 2);
  ws2.recevoir(enDirect("22", "bob"));
  assert.strictEqual(s.signaux.nombre, 3);
});

test("révocation : pas de nouvel abonnement ; un nouveau streamer est ajouté à la synchronisation", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  const ws = socketsCreees()[0];
  ws.recevoir(bienvenue("S1"));
  await vider();
  ws.recevoir(revocation("22", "user_removed"));
  assert.strictEqual(s.gestionnaire.etat().abonnements, 1);
  await vivre(s, ws, 600000);
  assert.strictEqual(postes(s).length, 2, "bob révoqué n'est pas redemandé");
  s.etat.loginsCourants = ["Alice", "bob", "carol"];
  await vivre(s, ws, 600000);
  assert.deepStrictEqual(postes(s).slice(2).map(idDuPoste), ["33"]);
  assert.strictEqual(socketsCreees().length, 1, "toujours la même session");
});

test("401 : jeton renouvelé et souscription refaite une fois", async () => {
  const s = creerScenario({
    surAbonnement: (options, n) => {
      if (n === 1) throw erreurHttp(401, { message: "invalid token" });
      return reponseAbonnement(options, n);
    },
  });
  await s.gestionnaire.demarrer();
  socketsCreees()[0].recevoir(bienvenue("S1"));
  await vider();
  assert.deepStrictEqual(s.enregistres, ["R2", "R3"], "le nouveau refresh_token est enregistré");
  assert.strictEqual(postes(s).length, 3);
  assert.strictEqual(s.gestionnaire.etat().abonnements, 2);
});

test("refresh_token refusé : arrêt propre, aucune connexion ni nouvel essai", async () => {
  const s = creerScenario({
    surRefresh: () => {
      throw erreurHttp(400, { message: "Invalid refresh token" });
    },
  });
  await s.gestionnaire.demarrer();
  await s.minuteur.avancer(120000);
  assert.strictEqual(socketsCreees().length, 0);
  assert.strictEqual(s.gestionnaire.etat().arrete, true);
  assert.ok(s.journal.erreurs.some((message) => message.includes("Twitch refuse le jeton (400)")));
  assert.strictEqual(s.signaux.nombre, 0);
});

test("aucun jeton enregistré : pas de connexion, message explicite", async () => {
  const s = creerScenario({ jetonInitial: null });
  await s.gestionnaire.demarrer();
  assert.strictEqual(socketsCreees().length, 0);
  assert.ok(s.journal.erreurs.some((message) => message.includes("aucun jeton utilisateur")));
});

test("coupure avant la bienvenue : nouvelles tentatives espacées (1 s, puis 2 s)", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  coupureReseau(socketsCreees()[0]);
  await s.minuteur.avancer(1000);
  assert.strictEqual(socketsCreees().length, 2);
  coupureReseau(socketsCreees()[1]);
  await s.minuteur.avancer(1999);
  assert.strictEqual(socketsCreees().length, 2);
  await s.minuteur.avancer(1);
  assert.strictEqual(socketsCreees().length, 3);
});

test("bienvenue absente dans le délai : la tentative est abandonnée puis reprise", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  const premier = socketsCreees()[0];
  await s.minuteur.avancer(15000);
  assert.strictEqual(premier.fermee, true);
  await s.minuteur.avancer(1000);
  assert.strictEqual(socketsCreees().length, 2);
});

test("aucun streamer suivi : pas de connexion, puis connexion dès qu'un streamer apparaît", async () => {
  const s = creerScenario({ logins: [] });
  await s.gestionnaire.demarrer();
  assert.strictEqual(socketsCreees().length, 0);
  s.etat.loginsCourants = ["alice"];
  await s.minuteur.avancer(600000);
  assert.strictEqual(socketsCreees().length, 1);
});

test("refus 400 d'un streamer : pas de nouvel essai, les autres restent souscrits", async () => {
  const s = creerScenario({
    surAbonnement: (options, n) => {
      if (idDuPoste(options) === "11") throw erreurHttp(400, { message: "refusé" });
      return reponseAbonnement(options, n);
    },
  });
  await s.gestionnaire.demarrer();
  const ws = socketsCreees()[0];
  ws.recevoir(bienvenue("S1"));
  await vider();
  await vivre(s, ws, 600000);
  assert.strictEqual(postes(s).filter((appel) => idDuPoste(appel) === "11").length, 1);
  assert.strictEqual(s.gestionnaire.etat().abonnements, 1);
});

test("limite de débit (429) : rien d'écarté, nouvel essai au passage suivant", async () => {
  const s = creerScenario({ surAbonnement: () => { throw erreurHttp(429); } });
  await s.gestionnaire.demarrer();
  const ws = socketsCreees()[0];
  ws.recevoir(bienvenue("S1"));
  await vider();
  await vivre(s, ws, 600000);
  // Le passage s'arrête au premier 429 (pas de rafale) ; le premier streamer est redemandé à la synchronisation.
  assert.strictEqual(postes(s).filter((appel) => idDuPoste(appel) === "22").length, 0, "les suivants attendent");
  assert.ok(postes(s).filter((appel) => idDuPoste(appel) === "11").length >= 2, "le streamer est redemandé à la synchronisation");
  assert.strictEqual(s.gestionnaire.etat().abonnements, 0);
});

test("base indisponible à l'enregistrement du jeton : la session continue, l'échec est journalisé", async () => {
  const s = creerScenario({ surEnregistrement: async () => { throw new Error("base indisponible"); } });
  await s.gestionnaire.demarrer();
  assert.strictEqual(socketsCreees().length, 1);
  assert.ok(s.journal.erreurs.some((message) => message.includes("jeton non enregistré en base")));
});

test("message illisible ou inconnu : ignoré sans effet", async () => {
  const s = creerScenario();
  await s.gestionnaire.demarrer();
  const ws = socketsCreees()[0];
  ws.recevoir("pas du json");
  ws.recevoir(JSON.stringify({ metadata: { message_type: "type-inconnu" } }));
  assert.strictEqual(s.signaux.nombre, 0);
  assert.strictEqual(socketsCreees().length, 1);
});

(async () => {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      process.stdout.write(`✔ ${nom}\n`);
    } catch (erreur) {
      echecs++;
      process.stderr.write(`✘ ${nom}\n${erreur.stack}\n`);
    }
  }
  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) EventSub Twitch en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`\nTous les tests EventSub Twitch passent (${tests.length})\n`);
  }
})();
