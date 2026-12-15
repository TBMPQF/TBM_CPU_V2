// Commandes personnalisées (utils/commandesPersonnalisees.js) : validation, correspondance, anti-spam, réponses du bot,
// limite par serveur, remplacement et cache. La collection est remplacée par un faux qui applique les mêmes filtres et
// mises à jour ; les requêtes réelles (index unique, remplacement) sont testées dans tests/test-mongo.js.
const assert = require("assert");
const Commande = require("../models/commandesPersonnalisees");
const {
  MAX_PAR_SERVEUR,
  DELAI_UTILISATEUR_MS,
  DELAI_SALON_MS,
  normaliser,
  valider,
  correspond,
  trouverCommande,
  commandesDuServeur,
  ajouterCommande,
  supprimerCommande,
  listerCommandes,
  resumeCommande,
  delaiLibre,
  marquerDelai,
  traiterCommandePersonnalisee,
} = require("../utils/commandesPersonnalisees");

// --- Faux de la collection ---
let lignes = [];
let lectures = 0;
const correspondFiltre = (ligne, filtre) => Object.entries(filtre).every(([cle, valeur]) => ligne[cle] === valeur);

Commande.find = (filtre) => {
  lectures++;
  const trouvees = lignes.filter((ligne) => correspondFiltre(ligne, filtre)).map((ligne) => ({ ...ligne }));
  return { lean: async () => trouvees };
};
Commande.exists = async (filtre) => (lignes.some((ligne) => correspondFiltre(ligne, filtre)) ? { _id: "present" } : null);
Commande.countDocuments = async (filtre) => lignes.filter((ligne) => correspondFiltre(ligne, filtre)).length;
Commande.updateOne = async (filtre, maj, options = {}) => {
  let ligne = lignes.find((l) => correspondFiltre(l, filtre));
  const insere = !ligne;
  if (insere) {
    if (!options.upsert) return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
    ligne = { _id: `id${lignes.length + 1}`, ...filtre };
    lignes.push(ligne);
    Object.assign(ligne, maj.$setOnInsert ?? {});
  }
  Object.assign(ligne, maj.$set ?? {});
  return { acknowledged: true, matchedCount: insere ? 0 : 1, upsertedCount: insere ? 1 : 0 };
};
Commande.deleteOne = async (filtre) => {
  const avant = lignes.length;
  lignes = lignes.filter((ligne) => !correspondFiltre(ligne, filtre));
  return { acknowledged: true, deletedCount: avant - lignes.length };
};

// Message factice : `envois` reçoit ce que le bot écrit dans le salon du message.
function fauxMessage({ serveur, auteur = "U1", salon = "C1", contenu = "", bot = false, webhookId } = {}) {
  const envois = [];
  const message = {
    guild: { id: serveur },
    author: { id: auteur, bot },
    channel: { id: salon, send: async (charge) => { envois.push(charge); return {}; } },
    content: contenu,
  };
  if (webhookId) message.webhookId = webhookId;
  return { message, envois };
}

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

test("normaliser : casse, espaces et accents composés", () => {
  assert.strictEqual(normaliser("  Bonjour   LE  monde "), "bonjour le monde");
  assert.strictEqual(normaliser("É"), "é");
  assert.strictEqual(normaliser(null), "");
});

test("valider : refuse un déclencheur trop court ou trop long", () => {
  assert.strictEqual(valider({ declencheur: "ok", reponse: "x" }).ok, false);
  assert.strictEqual(valider({ declencheur: "a".repeat(101), reponse: "x" }).ok, false);
  assert.strictEqual(valider({ declencheur: "abc", reponse: "x" }).ok, true);
});

test("valider : refuse un type inconnu, et « exact » est le type par défaut", () => {
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "salut", typeDeclenchement: "rigolo" }).ok, false);
  const sansType = valider({ declencheur: "bonjour", reponse: "salut" });
  assert.strictEqual(sansType.valeurs.typeDeclenchement, "exact");
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "salut", typeDeclenchement: "CONTIENT" }).valeurs.typeDeclenchement, "contient");
});

test("valider : refuse une réponse vide ou de plus de 500 caractères", () => {
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "   " }).ok, false);
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "a".repeat(501) }).ok, false);
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "a".repeat(500) }).ok, true);
});

test("valider : aucune mention de masse ni de rôle, mais une mention de membre reste permise", () => {
  assert.strictEqual(valider({ declencheur: "@everyone bonjour", reponse: "x" }).ok, false);
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "Hé @here" }).ok, false);
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "Bienvenue <@&123456789>" }).ok, false);
  assert.strictEqual(valider({ declencheur: "bonjour", reponse: "Bienvenue <@123456789>" }).ok, true);
});

test("valider : le déclencheur est enregistré normalisé", () => {
  const verifiee = valider({ declencheur: "  Bonjour  Tout  Le Monde", reponse: "x" });
  assert.strictEqual(verifiee.valeurs.declencheur, "bonjour tout le monde");
});

test("correspond : exact, commence et contient", () => {
  const exact = { declencheur: "bonjour", typeDeclenchement: "exact" };
  assert.strictEqual(correspond(exact, "bonjour"), true);
  assert.strictEqual(correspond(exact, "bonjour tout le monde"), false);

  const commence = { declencheur: "bonjour", typeDeclenchement: "commence" };
  assert.strictEqual(correspond(commence, "bonjour tout le monde"), true);
  assert.strictEqual(correspond(commence, "dire bonjour"), false);

  const contient = { declencheur: "bonjour", typeDeclenchement: "contient" };
  assert.strictEqual(correspond(contient, "dire bonjour à tous"), true);
  assert.strictEqual(correspond(contient, "salut"), false);
});

test("trouverCommande : renvoie la première commande de la liste qui correspond, sinon null", () => {
  const liste = [
    { declencheur: "bonjour", typeDeclenchement: "exact", reponse: "exacte" },
    { declencheur: "bonjour", typeDeclenchement: "contient", reponse: "contient" },
  ];
  assert.strictEqual(trouverCommande(liste, "bonjour").reponse, "exacte");
  assert.strictEqual(trouverCommande(liste, "salut"), null);
});

test("commandesDuServeur : une exacte passe avant une « contient » créée plus tôt et classée avant elle", async () => {
  // La « contient » est créée en premier et triée avant l'exacte, à la fois par date et par ordre alphabétique :
  // seul le rang du type peut donc placer l'exacte devant.
  const serveur = "SRV-ORDRE";
  await ajouterCommande(serveur, { declencheur: "aaa bbb", reponse: "a", typeDeclenchement: "contient", auteurID: "U" });
  await ajouterCommande(serveur, { declencheur: "zzz", reponse: "b", typeDeclenchement: "exact", auteurID: "U" });
  const liste = await commandesDuServeur(serveur);
  assert.deepStrictEqual(liste.map((commande) => commande.declencheur), ["zzz", "aaa bbb"]);
});

test("délais : un délai bloque jusqu'à sa fin, incluse", () => {
  marquerDelai("cle-delai-test", 10000, 1000);
  assert.strictEqual(delaiLibre("cle-delai-test", 5000), false);
  assert.strictEqual(delaiLibre("cle-delai-test", 10999), false);
  assert.strictEqual(delaiLibre("cle-delai-test", 11000), true);
});

test("message : sans commande sur le serveur, rien n'est envoyé et la base n'est lue qu'une fois", async () => {
  const serveur = "SRV-VIDE";
  const premier = fauxMessage({ serveur, contenu: "bonjour" });
  const second = fauxMessage({ serveur, contenu: "bonjour encore" });
  const lecturesAvant = lectures;
  assert.strictEqual(await traiterCommandePersonnalisee(premier.message, 1000), false);
  assert.strictEqual(await traiterCommandePersonnalisee(second.message, 2000), false);
  assert.strictEqual(premier.envois.length + second.envois.length, 0);
  assert.strictEqual(lectures - lecturesAvant, 1);
});

test("message : une commande exacte répond, et la réponse ne notifie aucune mention", async () => {
  await ajouterCommande("SRV-REP", { declencheur: "bonjour", reponse: "Salut !", auteurID: "U" });
  const { message, envois } = fauxMessage({ serveur: "SRV-REP", contenu: "  Bonjour " });
  assert.strictEqual(await traiterCommandePersonnalisee(message, 1000), true);
  assert.deepStrictEqual(envois[0], { content: "Salut !", allowedMentions: { parse: [] } });
});

test("message : les bots et les webhooks ne déclenchent jamais de réponse", async () => {
  await ajouterCommande("SRV-BOT", { declencheur: "bonjour", reponse: "Salut !", auteurID: "U" });
  const bot = fauxMessage({ serveur: "SRV-BOT", contenu: "bonjour", bot: true });
  const webhook = fauxMessage({ serveur: "SRV-BOT", contenu: "bonjour", webhookId: "W1" });
  assert.strictEqual(await traiterCommandePersonnalisee(bot.message, 1000), false);
  assert.strictEqual(await traiterCommandePersonnalisee(webhook.message, 1000), false);
  assert.strictEqual(bot.envois.length + webhook.envois.length, 0);
});

test("message : une commande « contient » répond au milieu d'une phrase", async () => {
  await ajouterCommande("SRV-CONT", { declencheur: "bonjour", reponse: "Salut", typeDeclenchement: "contient", auteurID: "U" });
  const { message } = fauxMessage({ serveur: "SRV-CONT", contenu: "hé bonjour tout le monde" });
  assert.strictEqual(await traiterCommandePersonnalisee(message, 1000), true);
});

test("message : anti-spam par membre (10 s) et par salon (3 s)", async () => {
  await ajouterCommande("SRV-SPAM", { declencheur: "ping", reponse: "pong", auteurID: "U" });
  const surMessage = (auteur, salon) => fauxMessage({ serveur: "SRV-SPAM", auteur, salon, contenu: "ping" }).message;
  assert.strictEqual(await traiterCommandePersonnalisee(surMessage("U1", "C1"), 100000), true);
  assert.strictEqual(await traiterCommandePersonnalisee(surMessage("U1", "C1"), 105000), false, "même membre : délai de 10 s");
  assert.strictEqual(await traiterCommandePersonnalisee(surMessage("U2", "C1"), 101000), false, "même salon : délai de 3 s");
  assert.strictEqual(await traiterCommandePersonnalisee(surMessage("U2", "C2"), 101000), true, "autre salon : répond");
  assert.strictEqual(await traiterCommandePersonnalisee(surMessage("U1", "C1"), 100000 + DELAI_UTILISATEUR_MS), true, "délai écoulé");
  assert.ok(DELAI_SALON_MS < DELAI_UTILISATEUR_MS);
});

test("message : deux messages identiques reçus en même temps ne donnent qu'une réponse", async () => {
  await ajouterCommande("SRV-SIMULT", { declencheur: "ping", reponse: "pong", auteurID: "U" });
  const premier = fauxMessage({ serveur: "SRV-SIMULT", auteur: "U1", salon: "C1", contenu: "ping" }).message;
  const second = fauxMessage({ serveur: "SRV-SIMULT", auteur: "U1", salon: "C1", contenu: "ping" }).message;
  const resultats = await Promise.all([
    traiterCommandePersonnalisee(premier, 1000),
    traiterCommandePersonnalisee(second, 1000),
  ]);
  assert.deepStrictEqual(resultats.sort(), [false, true]);
});

test("limite : 25 commandes au plus par serveur, mais une commande existante peut être remplacée", async () => {
  const serveur = "SRV-LIMITE";
  for (let i = 0; i < MAX_PAR_SERVEUR; i++) {
    const resultat = await ajouterCommande(serveur, { declencheur: `commande ${i}`, reponse: "r", auteurID: "U" });
    assert.strictEqual(resultat.ok, true);
  }
  const refusee = await ajouterCommande(serveur, { declencheur: "commande en trop", reponse: "r", auteurID: "U" });
  assert.strictEqual(refusee.ok, false);
  assert.match(refusee.erreur, /25/);

  const remplacee = await ajouterCommande(serveur, { declencheur: "Commande 3", reponse: "nouvelle", auteurID: "U" });
  assert.deepStrictEqual(remplacee, { ok: true, remplacee: true });
  const liste = await listerCommandes(serveur);
  assert.strictEqual(liste.length, MAX_PAR_SERVEUR);
  assert.strictEqual(liste.find((commande) => commande.declencheur === "commande 3").reponse, "nouvelle");
});

test("suppression : vrai une seule fois, quelle que soit la casse du déclencheur", async () => {
  await ajouterCommande("SRV-DEL", { declencheur: "bonjour", reponse: "Salut", auteurID: "U" });
  assert.strictEqual(await supprimerCommande("SRV-DEL", "  BONJOUR "), true);
  assert.strictEqual(await supprimerCommande("SRV-DEL", "bonjour"), false);
});

test("cache : une suppression prend effet tout de suite, sans attendre l'expiration du cache", async () => {
  const serveur = "SRV-CACHE";
  await ajouterCommande(serveur, { declencheur: "bonjour", reponse: "Salut", auteurID: "U" });
  const { message } = fauxMessage({ serveur, contenu: "bonjour" });
  assert.strictEqual(await traiterCommandePersonnalisee(message, 1000), true);
  await supprimerCommande(serveur, "bonjour");
  const apres = fauxMessage({ serveur, contenu: "bonjour" });
  assert.strictEqual(await traiterCommandePersonnalisee(apres.message, 100000), false);
});

test("affichage : un résumé tronque les textes longs", () => {
  const resume = resumeCommande({ declencheur: "a".repeat(100), typeDeclenchement: "exact", reponse: "b".repeat(200) });
  assert.ok(resume.length < 200, `résumé trop long : ${resume.length}`);
  assert.match(resume, /…/);
});

(async () => {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    lignes = [];
    try {
      await fonction();
      process.stdout.write(`✔ ${nom}\n`);
    } catch (erreur) {
      echecs++;
      process.stderr.write(`✘ ${nom}\n${erreur.stack}\n`);
    }
  }
  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) de commandes personnalisées en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`\nTous les tests de commandes personnalisées passent (${tests.length})\n`);
  }
})();
