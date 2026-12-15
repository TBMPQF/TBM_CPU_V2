"use strict";
// Tests du récapitulatif hebdomadaire (utils/recapHebdo.js) : créneau du dimanche soir à Paris, calcul du bilan,
// publication une seule fois par semaine (y compris si deux vérifications se chevauchent), remise à zéro des
// compteurs, nouvelle tentative après un échec d'envoi (sans second bilan si le message est publié malgré l'erreur).
// Lancement : node tests/test-recap-hebdo.js (depuis la racine
// du dépôt). Aucune base de données ni réseau : les modèles et le salon Discord sont remplacés par des faux.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");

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
    if (operateur === "$gt") return valeur !== undefined && valeur > argument;
    throw new Error(`filtre non géré dans le test : ${operateur}`);
  });
}

function appliquerMaj(document, maj) {
  for (const [operateur, champs] of Object.entries(maj)) {
    if (operateur !== "$set") throw new Error(`mise à jour non gérée dans le test : ${operateur}`);
    Object.assign(document, champs);
  }
}

// Collection factice. Chaque opération s'exécute d'un bloc, comme les écritures conditionnelles de MongoDB.
function collectionFactice(documents) {
  const trouver = (filtre) => documents.find((d) => correspond(d, filtre));
  return {
    documents,
    find(filtre) {
      let resultat = documents.filter((d) => correspond(d, filtre));
      const curseur = {
        select: () => curseur,
        // Seul le tri par _id ascendant est géré (celui de verifierRecaps).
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
    async updateMany(filtre, maj) {
      const cibles = documents.filter((d) => correspond(d, filtre));
      cibles.forEach((d) => appliquerMaj(d, maj));
      return { matchedCount: cibles.length, modifiedCount: cibles.length };
    },
  };
}

const Configs = collectionFactice([]);
const Membres = collectionFactice([]);
remplacer("models/serverConfig.js", Configs);
remplacer("models/experience.js", Membres);

const { cleRecapPour, calculerBilan, construireEmbedRecap, verifierRecaps, demarrerRecapHebdo } = require(
  path.join(RACINE, "utils", "recapHebdo.js")
);
const { formaterVocal } = require(path.join(RACINE, "utils", "journalBoutique.js"));

// ---------------------------------------------------------------------------------------------------------------
// Jeu de données : deux serveurs publient, un troisième n'a pas de salon des annonces, un quatrième n'est pas configuré.
// ---------------------------------------------------------------------------------------------------------------

const DIMANCHE = new Date("2026-12-13T18:30:00Z"); // dimanche 19 h 30 à Paris (heure d'hiver)
const DIX_MINUTES = 10 * 60 * 1000;
const BOT_ID = "BOT";

const CONFIGURATIONS = [
  { _id: "c1", serverID: "S1", AnnoucementChannelID: "ANN1", dernierRecap: null },
  { _id: "c2", serverID: "S2", AnnoucementChannelID: "ANN2", dernierRecap: null },
  { _id: "c3", serverID: "S3", AnnoucementChannelID: null, dernierRecap: null }, // sans salon des annonces : ignoré
];
const MEMBRES = [
  { userID: "A", serverID: "S1", semaineMessages: 10, semaineXP: 50, semaineVocal: 3600 },
  { userID: "B", serverID: "S1", semaineMessages: 30, semaineXP: 0, semaineVocal: 0 },
  { userID: "C", serverID: "S1", semaineMessages: 0, semaineXP: 20, semaineVocal: 7200 },
  { userID: "D", serverID: "S1", semaineMessages: 5, semaineXP: 100, semaineVocal: 60 },
  { userID: "E", serverID: "S1", semaineMessages: 1, semaineXP: 1, semaineVocal: 1 },
  { userID: "Z", serverID: "S1", semaineMessages: 0, semaineXP: 0, semaineVocal: 0 }, // inactif : ni compté ni affiché
  { userID: "F", serverID: "S2", semaineMessages: 3, semaineXP: 9, semaineVocal: 120 },
  { userID: "G", serverID: "S4", semaineMessages: 7, semaineXP: 7, semaineVocal: 7 }, // serveur sans configuration
];

let salonS1;
let salonS2;
let bot;

// Salon factice : les messages envoyés sont notés ; `echec` fait échouer l'envoi, comme une panne de Discord, et
// `publieMalgreErreur` fait qu'il réussit quand même côté Discord (la réponse est perdue).
function salonFaux() {
  const salon = { envois: [], publies: [], echec: false, publieMalgreErreur: false };
  salon.send = async (contenu) => {
    if (salon.echec && !salon.publieMalgreErreur) throw new Error("Discord indisponible");
    const message = {
      id: `R${salon.publies.length + 1}`,
      author: { id: BOT_ID },
      nonce: contenu.nonce,
      embeds: contenu.embeds.map((embed) => embed.toJSON()),
      createdTimestamp: Date.now(),
    };
    salon.envois.push(contenu);
    salon.publies.push(message);
    if (salon.echec) throw new Error("Discord indisponible : réponse perdue");
    return message;
  };
  // Forme « messages récents », utilisée après un échec d'envoi.
  salon.messages = { fetch: async () => new Map(salon.publies.map((m) => [m.id, m])) };
  return salon;
}

const config = (serverID) => Configs.documents.find((c) => c.serverID === serverID);
const membre = (userID) => Membres.documents.find((m) => m.userID === userID);

function preparer() {
  Configs.documents.splice(0, Configs.documents.length, ...JSON.parse(JSON.stringify(CONFIGURATIONS)));
  Membres.documents.splice(0, Membres.documents.length, ...JSON.parse(JSON.stringify(MEMBRES)));
  journal = [];
  salonS1 = salonFaux();
  salonS2 = salonFaux();
  bot = {
    user: { id: BOT_ID },
    guilds: {
      cache: new Map([
        ["S1", { channels: { cache: new Map([["ANN1", salonS1]]) } }],
        ["S2", { channels: { cache: new Map([["ANN2", salonS2]]) } }],
      ]),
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
  process.stdout.write("Créneau\n");

  await test("dimanche à partir de 19 h, heure de Paris, hiver comme été", () => {
    assert.strictEqual(cleRecapPour(new Date("2026-12-13T18:30:00Z")), "2026-12-13"); // 19 h 30, heure d'hiver
    assert.strictEqual(cleRecapPour(new Date("2026-12-13T18:00:00Z")), "2026-12-13"); // 19 h pile : inclus
    assert.strictEqual(cleRecapPour(new Date("2026-12-13T17:59:00Z")), null); // 18 h 59 : trop tôt
    assert.strictEqual(cleRecapPour(new Date("2026-06-14T17:00:00Z")), "2026-06-14"); // 19 h, heure d'été
    assert.strictEqual(cleRecapPour(new Date("2026-12-12T19:00:00Z")), null); // samedi
    assert.strictEqual(cleRecapPour(new Date("2026-12-14T19:00:00Z")), null); // lundi
  });

  process.stdout.write("Bilan et message\n");

  await test("bilan : totaux, trois meilleurs par catégorie, zéros exclus", () => {
    const bilan = calculerBilan([
      { userID: "A", semaineMessages: 10, semaineXP: 50, semaineVocal: 3600 },
      { userID: "B", semaineMessages: 30, semaineXP: 0, semaineVocal: 0 },
      { userID: "C", semaineMessages: 0, semaineXP: 20, semaineVocal: 7200 },
      { userID: "D", semaineMessages: 5, semaineXP: 100, semaineVocal: 60 },
      { userID: "E", semaineMessages: 1, semaineXP: 1, semaineVocal: 1 },
    ]);
    assert.strictEqual(bilan.participants, 5);
    assert.strictEqual(bilan.messages, 46);
    assert.strictEqual(bilan.xp, 171);
    assert.strictEqual(bilan.vocal, 10861);
    assert.deepStrictEqual(bilan.topMessages.map((t) => t.userID), ["B", "A", "D"]);
    assert.deepStrictEqual(bilan.topXP.map((t) => t.userID), ["D", "A", "C"]);
    assert.deepStrictEqual(bilan.topVocal.map((t) => t.userID), ["C", "A", "D"]);
    assert.deepStrictEqual(bilan.topVocal[0], { userID: "C", valeur: 7200 });
  });

  await test("message : trois champs, vocal formaté, semaine vide acceptée", () => {
    const bilan = calculerBilan([{ userID: "A", semaineMessages: 10, semaineXP: 50, semaineVocal: 3600 }]);
    const embed = construireEmbedRecap(bilan, "2026-12-13").toJSON();
    assert.strictEqual(embed.title, "📊 Récap de la semaine");
    assert.ok(embed.description.includes("13 décembre"), embed.description);
    assert.strictEqual(embed.fields.length, 3);
    assert.ok(embed.fields[0].name.includes("10"), embed.fields[0].name);
    assert.ok(embed.fields[1].name.includes(formaterVocal(3600)), embed.fields[1].name);
    assert.ok(embed.fields[1].value.includes("<@A>"));
    const vide = construireEmbedRecap(calculerBilan([]), "2026-12-13").toJSON();
    assert.ok(vide.fields.every((champ) => champ.value === "Aucune activité cette semaine."));
  });

  process.stdout.write("Publication\n");

  await test("publication : une fois par serveur, compteurs remis à zéro, les autres intacts", async () => {
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(salonS2.envois.length, 1);
    assert.strictEqual(config("S1").dernierRecap, "2026-12-13");
    assert.strictEqual(config("S3").dernierRecap, null);
    const embed = salonS1.envois[0].embeds[0].toJSON();
    assert.ok(embed.description.includes("5 membre(s) actif(s)"), embed.description);
    assert.ok(embed.fields[0].name.includes("46"), embed.fields[0].name);
    for (const id of ["A", "B", "C", "D", "E", "Z", "F"]) {
      assert.deepStrictEqual([membre(id).semaineMessages, membre(id).semaineXP, membre(id).semaineVocal], [0, 0, 0], id);
    }
    assert.deepStrictEqual([membre("G").semaineMessages, membre("G").semaineXP, membre("G").semaineVocal], [7, 7, 7]);
  });

  await test("une seule publication par semaine, même si deux vérifications se chevauchent", async () => {
    await Promise.all([verifierRecaps(bot, DIMANCHE), verifierRecaps(bot, DIMANCHE)]);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(salonS2.envois.length, 1);
    await verifierRecaps(bot, new Date(DIMANCHE.getTime() + DIX_MINUTES));
    assert.strictEqual(salonS1.envois.length, 1);
  });

  await test("deux documents pour un même serveur : une seule publication, le plus ancien fait foi", async () => {
    Configs.documents.push({ _id: "c1bis", serverID: "S1", AnnoucementChannelID: "ANN1", dernierRecap: null });
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(salonS2.envois.length, 1);
    assert.strictEqual(Configs.documents.find((d) => d._id === "c1bis").dernierRecap, null);
    await verifierRecaps(bot, new Date(DIMANCHE.getTime() + DIX_MINUTES));
    assert.strictEqual(salonS1.envois.length, 1);
  });

  await test("chaque bilan porte un nonce court et enforceNonce ; la semaine suivante, le nonce change", async () => {
    await verifierRecaps(bot, DIMANCHE);
    await verifierRecaps(bot, new Date(DIMANCHE.getTime() + 7 * 24 * 60 * 60 * 1000));
    const [premier, suivant] = salonS1.envois;
    assert.strictEqual(premier.enforceNonce, true);
    assert.ok(typeof premier.nonce === "string" && premier.nonce.length <= 25, `nonce : ${premier.nonce}`);
    assert.notStrictEqual(premier.nonce, suivant.nonce);
  });

  process.stdout.write("Échecs\n");

  await test("échec d'envoi : semaine rendue à la valeur précédente, compteurs intacts, autres serveurs publiés", async () => {
    config("S1").dernierRecap = "2026-12-06"; // la semaine précédente
    salonS1.echec = true;
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(config("S1").dernierRecap, "2026-12-06");
    assert.strictEqual(membre("A").semaineMessages, 10);
    assert.strictEqual(salonS2.envois.length, 1);
    assert.ok(journal.some((ligne) => ligne.includes("recap hebdo : serveur S1")), journal.join("\n"));
  });

  await test("nouvelle tentative au passage suivant, une fois Discord revenu", async () => {
    salonS1.echec = true;
    await verifierRecaps(bot, DIMANCHE);
    salonS1.echec = false;
    await verifierRecaps(bot, new Date(DIMANCHE.getTime() + DIX_MINUTES));
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(config("S1").dernierRecap, "2026-12-13");
    assert.strictEqual(membre("A").semaineMessages, 0);
    assert.strictEqual(salonS2.envois.length, 1);
  });

  await test("salon des annonces introuvable : semaine rendue, erreur journalisée", async () => {
    Configs.documents.push({ _id: "c6", serverID: "S6", AnnoucementChannelID: "ABSENT", dernierRecap: null });
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(config("S6").dernierRecap, null);
    assert.ok(journal.some((ligne) => ligne.includes("recap hebdo : serveur S6")), journal.join("\n"));
  });

  process.stdout.write("Envoi en erreur alors que le bilan est publié\n");

  await test("salon illisible après une erreur d'envoi : semaine rendue, compteurs intacts", async () => {
    salonS1.echec = true;
    salonS1.messages.fetch = async () => {
      throw new Error("accès refusé");
    };
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(config("S1").dernierRecap, null);
    assert.strictEqual(membre("A").semaineMessages, 10);
    assert.ok(journal.some((ligne) => ligne.includes("recap hebdo : serveur S1")), journal.join("\n"));
  });

  await test("erreur d'envoi (réponse perdue) : le bilan publié est retrouvé, pas de second bilan, compteurs remis à zéro", async () => {
    salonS1.echec = true;
    salonS1.publieMalgreErreur = true;
    await verifierRecaps(bot, DIMANCHE);
    assert.strictEqual(salonS1.envois.length, 1);
    assert.strictEqual(config("S1").dernierRecap, "2026-12-13"); // semaine gardée
    assert.strictEqual(membre("A").semaineMessages, 0);
    salonS1.echec = false;
    salonS1.publieMalgreErreur = false;
    await verifierRecaps(bot, new Date(DIMANCHE.getTime() + DIX_MINUTES));
    assert.strictEqual(salonS1.envois.length, 1);
    assert.ok(journal.some((ligne) => ligne.includes("Erreur après publication")), journal.join("\n"));
  });

  process.stdout.write("Créneau fermé et minuteur\n");

  await test("hors du créneau : ni publication, ni remise à zéro", async () => {
    assert.deepStrictEqual(await verifierRecaps(bot, new Date("2026-12-14T19:00:00Z")), []);
    assert.strictEqual(salonS1.envois.length, 0);
    assert.strictEqual(membre("A").semaineMessages, 10);
  });

  await test("démarrage : un seul minuteur, même appelé deux fois", () => {
    const premier = demarrerRecapHebdo({ bot });
    const second = demarrerRecapHebdo({ bot });
    clearInterval(premier);
    assert.strictEqual(second, premier);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du récapitulatif hebdomadaire passent\n");
  }
})();
