"use strict";
// Tests du rappel Daily (utils/taches.js) : un rappel par serveur et par jour, même avec deux documents pour un même
// serveur ou deux passages simultanés. Une erreur d'envoi annule la réservation et la tentative reprend une heure plus
// tard, sauf si le rappel est publié malgré l'erreur : il est alors retrouvé dans le salon, sans second envoi. Une erreur
// d'enregistrement après l'envoi ne fait pas republier. Le démarrage ne crée qu'un jeu de minuteries.
// Lancement : node tests/test-rappel-daily.js (depuis la racine du dépôt). Aucune base de données ni réseau : le modèle,
// les tâches voisines et le salon Discord sont remplacés par des faux.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const MINUTE = 60 * 1000;
const HEURE = 60 * MINUTE;
const JOUR = 24 * HEURE;
const T0 = Date.parse("2026-12-06T10:00:00Z");
const BOT_ID = "BOT";

// Erreurs de la console : notées, pour que les échecs attendus restent silencieux.
let journal = [];
console.error = (...args) => journal.push(args.map(String).join(" "));

// Remplace un module du dépôt par un faux dans le cache : le code testé le reçoit à son require.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// ---------------------------------------------------------------------------------------------------------------
// Base factice : filtres et mises à jour limités à ceux qu'utilise le code testé.
// ---------------------------------------------------------------------------------------------------------------

function correspond(document, filtre) {
  return Object.entries(filtre).every(([cle, condition]) =>
    cle === "$or"
      ? condition.some((alternative) => correspond(document, alternative))
      : correspondValeur(document[cle], condition)
  );
}

function correspondValeur(valeur, condition) {
  if (condition === null || typeof condition !== "object") return (valeur ?? null) === condition;
  return Object.entries(condition).every(([operateur, argument]) => {
    if (operateur === "$ne") return (valeur ?? null) !== argument;
    if (operateur === "$nin") return !argument.some((v) => (valeur ?? null) === v);
    if (operateur === "$lte") return valeur != null && valeur <= argument;
    throw new Error(`filtre non géré dans le test : ${operateur}`);
  });
}

function appliquerMaj(document, maj) {
  for (const [operateur, champs] of Object.entries(maj)) {
    if (operateur !== "$set") throw new Error(`mise à jour non gérée dans le test : ${operateur}`);
    Object.assign(document, champs);
  }
}

// Chaque opération s'exécute d'un bloc, comme les écritures conditionnelles de MongoDB.
function collectionFactice(documents) {
  const trouver = (filtre) => documents.find((d) => correspond(d, filtre));
  return {
    documents,
    find(filtre) {
      let resultat = documents.filter((d) => correspond(d, filtre));
      const curseur = {
        // Seul le tri par _id ascendant est géré (celui de rappelDaily).
        sort: () => {
          resultat = [...resultat].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
          return curseur;
        },
        lean: async () => resultat.map((d) => ({ ...d })),
      };
      return curseur;
    },
    async findOneAndUpdate(filtre, maj, options = {}) {
      const trouve = trouver(filtre);
      if (!trouve) return null;
      const avant = { ...trouve };
      appliquerMaj(trouve, maj);
      return options.returnDocument === 'after' ? { ...trouve } : avant;
    },
    async updateOne(filtre, maj) {
      const trouve = trouver(filtre);
      if (trouve) appliquerMaj(trouve, maj);
      return { matchedCount: trouve ? 1 : 0 };
    },
  };
}

const Configs = collectionFactice([]);
remplacer("models/serverConfig.js", Configs);
remplacer("utils/cadence.js", { pause: async () => {}, DELAI_ENTRE_APPELS_MS: 1000 }); // pas de délai réel entre serveurs
// Les autres tâches du planificateur ne servent pas ici.
for (const tache of ["utils/filErreurs.js", "utils/saviezVous.js", "utils/tickets.js", "utils/boutique.js", "utils/journal.js"]) {
  remplacer(tache, {});
}

const { rappelDaily, demarrerTaches } = require(path.join(RACINE, "utils", "taches.js"));

// ---------------------------------------------------------------------------------------------------------------
// Jeu de données : trois serveurs ; le troisième n'a pas de salon Daily.
// ---------------------------------------------------------------------------------------------------------------

const CONFIGURATIONS = [
  { _id: "d1", serverID: "S1", dailyChannelID: "DAILY1", dailyMessageID: null, dailyDernierEnvoi: null },
  { _id: "d2", serverID: "S2", dailyChannelID: "DAILY2", dailyMessageID: null, dailyDernierEnvoi: null },
  { _id: "d3", serverID: "S3", dailyChannelID: null, dailyMessageID: null, dailyDernierEnvoi: null },
];

let salonS1;
let salonS2;
let bot;
let messagesEnvoyes = 0;

// Salon factice : garde ses messages (pour les retrouver et les supprimer) et note les envois ; `echec` fait échouer l'envoi.
function salonFaux(nom) {
  const salon = {
    envois: [],
    supprimes: [],
    presents: new Set(),
    publies: [],
    echec: false,
    publieMalgreErreur: false, // envoi publié côté Discord, mais la réponse n'arrive pas
    guild: { name: `Serveur ${nom}`, iconURL: () => null },
  };
  salon.messages = {
    fetch: async (id) => {
      // Forme « messages récents » (après un échec d'envoi) : les messages du bot encore présents dans le salon.
      if (typeof id === "object") return new Map(salon.publies.filter((m) => salon.presents.has(m.id)).map((m) => [m.id, m]));
      if (!salon.presents.has(id)) return null;
      return {
        id,
        delete: async () => {
          salon.presents.delete(id);
          salon.supprimes.push(id);
        },
      };
    },
  };
  salon.send = async (contenu) => {
    if (salon.echec && !salon.publieMalgreErreur) throw new Error("Discord indisponible");
    const id = `M${++messagesEnvoyes}`;
    const message = {
      id,
      author: { id: BOT_ID },
      nonce: contenu.nonce,
      embeds: contenu.embeds.map((embed) => embed.toJSON()),
      createdTimestamp: Date.now(),
    };
    salon.envois.push({ id, contenu });
    salon.presents.add(id);
    salon.publies.push(message);
    if (salon.echec) throw new Error("Discord indisponible : réponse perdue");
    return { id };
  };
  return salon;
}

const config = (id) => Configs.documents.find((c) => c._id === id);

function preparer() {
  Configs.documents.splice(0, Configs.documents.length, ...JSON.parse(JSON.stringify(CONFIGURATIONS)));
  journal = [];
  messagesEnvoyes = 0;
  salonS1 = salonFaux("S1");
  salonS2 = salonFaux("S2");
  bot = {
    user: { id: BOT_ID },
    channels: {
      cache: new Map([
        ["DAILY1", salonS1],
        ["DAILY2", salonS2],
      ]),
      fetch: async () => null,
    },
  };
}

let echecs = 0;
async function test(nom, fonction) {
  preparer();
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  process.stdout.write("Rappel par serveur\n");

  await test("un rappel par serveur configuré, date et identifiant enregistrés", async () => {
    await rappelDaily(bot, T0);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(salonS2.envois.length, 1);
    assert.ok(salonS1.envois[0].contenu.embeds[0].toJSON().description.includes("récupérer"));
    assert.strictEqual(config("d1").dailyDernierEnvoi.getTime(), T0);
    assert.strictEqual(config("d1").dailyMessageID, salonS1.envois[0].id);
    assert.strictEqual(config("d3").dailyDernierEnvoi, null); // salon Daily non configuré : rien
  });

  await test("chaque rappel porte un nonce court et enforceNonce, pour qu'une nouvelle tentative ne le duplique pas", async () => {
    await rappelDaily(bot, T0);
    const { nonce, enforceNonce } = salonS1.envois[0].contenu;
    assert.strictEqual(enforceNonce, true);
    assert.ok(typeof nonce === "string" && nonce.length > 0 && nonce.length <= 25, `nonce : ${nonce}`);
  });

  await test("le rappel du lendemain a un autre nonce", async () => {
    await rappelDaily(bot, T0);
    await rappelDaily(bot, T0 + 25 * HEURE);
    assert.notStrictEqual(salonS1.envois[0].contenu.nonce, salonS1.envois[1].contenu.nonce);
  });

  await test("pas de second rappel avant 24 h", async () => {
    await rappelDaily(bot, T0);
    await rappelDaily(bot, T0 + 23 * HEURE);
    assert.strictEqual(salonS1.envois.length, 1);
  });

  await test("après 24 h : nouveau rappel, le précédent est supprimé", async () => {
    await rappelDaily(bot, T0);
    const premier = salonS1.envois[0].id;
    await rappelDaily(bot, T0 + 25 * HEURE);
    assert.strictEqual(salonS1.envois.length, 2);
    assert.deepStrictEqual(salonS1.supprimes, [premier]);
    assert.strictEqual(config("d1").dailyMessageID, salonS1.envois[1].id);
  });

  process.stdout.write("Doublons et passages simultanés\n");

  await test("deux documents pour un même serveur : un seul rappel, le plus ancien fait foi", async () => {
    Configs.documents.push({ _id: "d1bis", serverID: "S1", dailyChannelID: "DAILY1", dailyMessageID: null, dailyDernierEnvoi: null });
    await rappelDaily(bot, T0);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(config("d1bis").dailyDernierEnvoi, null);
  });

  await test("deux passages simultanés : un seul rappel par serveur", async () => {
    await Promise.all([rappelDaily(bot, T0), rappelDaily(bot, T0)]);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(salonS2.envois.length, 1);
  });

  process.stdout.write("Échecs\n");

  await test("échec d'envoi : réservation annulée, nouvelle tentative une heure plus tard", async () => {
    salonS1.echec = true;
    await rappelDaily(bot, T0 + 3 * JOUR);
    assert.strictEqual(salonS1.envois.length, 0);
    assert.strictEqual(config("d1").dailyDernierEnvoi, null);
    salonS1.echec = false;
    await rappelDaily(bot, T0 + 3 * JOUR + 10 * MINUTE); // encore en attente
    assert.strictEqual(salonS1.envois.length, 0);
    await rappelDaily(bot, T0 + 3 * JOUR + 61 * MINUTE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.ok(journal.some((ligne) => ligne.includes("[DAILY] Rappel impossible pour le serveur S1")), journal.join("\n"));
  });

  await test("erreur d'enregistrement après l'envoi : pas de second rappel dans la journée", async () => {
    const enregistrer = Configs.updateOne;
    Configs.updateOne = async (filtre, maj) => {
      if (maj.$set && "dailyMessageID" in maj.$set) throw new Error("base indisponible");
      return enregistrer(filtre, maj);
    };
    try {
      await rappelDaily(bot, T0 + 6 * JOUR);
    } finally {
      Configs.updateOne = enregistrer;
    }
    assert.strictEqual(salonS1.envois.length, 1);
    await rappelDaily(bot, T0 + 6 * JOUR + 10 * MINUTE);
    await rappelDaily(bot, T0 + 6 * JOUR + 2 * HEURE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.ok(journal.some((ligne) => ligne.includes("enregistrement du rappel Daily")), journal.join("\n"));
  });

  process.stdout.write("Envoi en erreur alors que le rappel est publié\n");

  await test("salon illisible après une erreur d'envoi : réservation annulée, comme avant la vérification", async () => {
    salonS1.echec = true;
    const lire = salonS1.messages.fetch;
    salonS1.messages.fetch = async (id) => {
      if (typeof id === "object") throw new Error("accès refusé");
      return lire(id);
    };
    await rappelDaily(bot, T0 + 7 * JOUR);
    assert.strictEqual(config("d1").dailyDernierEnvoi, null);
    assert.strictEqual(salonS1.envois.length, 0);
    assert.ok(journal.some((ligne) => ligne.includes("[DAILY] Rappel impossible pour le serveur S1")), journal.join("\n"));
  });

  await test("erreur d'envoi (réponse perdue) : le rappel publié est retrouvé, pas de second rappel", async () => {
    salonS1.echec = true;
    salonS1.publieMalgreErreur = true;
    await rappelDaily(bot, T0 + 8 * JOUR);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(config("d1").dailyDernierEnvoi.getTime(), T0 + 8 * JOUR); // réservation gardée
    assert.strictEqual(config("d1").dailyMessageID, salonS1.envois[0].id); // identifiant enregistré pour le prochain rappel
    salonS1.echec = false;
    salonS1.publieMalgreErreur = false;
    await rappelDaily(bot, T0 + 8 * JOUR + 10 * MINUTE);
    await rappelDaily(bot, T0 + 8 * JOUR + 2 * HEURE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.ok(journal.some((ligne) => ligne.includes("Erreur après publication")), journal.join("\n"));
  });

  process.stdout.write("Démarrage\n");

  await test("démarrage : un seul jeu de minuteries, même appelé deux fois", () => {
    const originaux = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    let minuteriesCreees = 0;
    globalThis.setTimeout = () => {
      minuteriesCreees++;
      return {};
    };
    globalThis.setInterval = () => {
      minuteriesCreees++;
      return {};
    };
    try {
      demarrerTaches(bot);
      demarrerTaches(bot);
    } finally {
      globalThis.setTimeout = originaux.setTimeout;
      globalThis.setInterval = originaux.setInterval;
    }
    assert.strictEqual(minuteriesCreees, 4); // deux délais et deux intervalles, une seule fois
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du rappel Daily passent\n");
  }
})();
