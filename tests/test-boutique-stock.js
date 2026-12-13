"use strict";
// Tests du stock limité et des promotions de la boutique (utils/boutique.js, utils/boutiqueCatalogue.js) : réservation
// atomique du stock, restitution après un refus ou un échec, prix payé pendant une promotion, vitrine et saisies.
// Lancement : node tests/test-boutique-stock.js (depuis la racine du dépôt). Aucun réseau ni base de données : les
// modèles, le module d'XP et le journal sont remplacés par des faux, qui exécutent chaque opération d'un bloc.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const SERVEUR = "S1";
const HEURE = 3600e3;

// Erreurs de la console : notées, pour que les refus et les annulations attendus restent silencieux.
let journal = [];
console.error = (...args) => journal.push(args.map(String).join(" "));

// Remplace un module du dépôt par un faux dans le cache : le code testé le reçoit à son require.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// ---------------------------------------------------------------------------------------------------------------
// Bases factices
// ---------------------------------------------------------------------------------------------------------------

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Copie profonde qui conserve les dates (les comparaisons en dépendent).
function cloner(valeur) {
  if (valeur instanceof Date) return new Date(valeur.getTime());
  if (Array.isArray(valeur)) return valeur.map(cloner);
  if (valeur && typeof valeur === "object") {
    return Object.fromEntries(Object.entries(valeur).map(([cle, v]) => [cle, cloner(v)]));
  }
  return valeur;
}

function egaux(a, b) {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

// Sous-ensemble des filtres MongoDB utilisés par le code testé.
function correspond(document, filtre) {
  return Object.entries(filtre).every(([champ, condition]) => correspondValeur(document[champ], condition));
}

function correspondValeur(valeur, condition) {
  const estOperateur =
    condition !== null && typeof condition === "object" && !Array.isArray(condition) && !(condition instanceof Date);
  if (!estOperateur) return egaux(valeur, condition);
  return Object.entries(condition).every(([operateur, argument]) => {
    switch (operateur) {
      case "$gte":
        return valeur !== undefined && valeur >= argument;
      case "$gt":
        return valeur !== undefined && valeur > argument;
      case "$not":
        return !correspondValeur(valeur, argument);
      case "$elemMatch":
        return Array.isArray(valeur) && valeur.some((element) => correspond(element, argument));
      default:
        throw new Error(`filtre non géré dans le test : ${operateur}`);
    }
  });
}

// Mises à jour utilisées par le code testé.
function appliquerMaj(document, maj) {
  for (const [operateur, champs] of Object.entries(maj)) {
    for (const [champ, valeur] of Object.entries(champs)) {
      switch (operateur) {
        case "$inc":
          document[champ] = (document[champ] ?? 0) + valeur;
          break;
        case "$set":
          document[champ] = cloner(valeur);
          break;
        case "$push":
          document[champ] = [...(document[champ] ?? []), cloner(valeur)];
          break;
        case "$pull":
          document[champ] = (document[champ] ?? []).filter((element) => !correspond(element, valeur));
          break;
        default:
          throw new Error(`mise à jour non gérée dans le test : ${operateur}`);
      }
    }
  }
}

// Profils des membres. « concurrence » programme une écriture venue d'ailleurs, exécutée juste après la prochaine
// lecture : c'est ainsi qu'un solde change entre la lecture du profil et le débit.
function collectionUtilisateurs() {
  const documents = [];
  let attente = [];
  const apresLecture = () => {
    const fonctions = attente;
    attente = [];
    fonctions.forEach((fonction) => fonction(documents));
  };
  return {
    documents,
    ajouter(document) {
      documents.push(document);
    },
    concurrence(fonction) {
      attente.push(fonction);
    },
    reinitialiser() {
      documents.length = 0;
      attente = [];
    },
    async findOne(filtre) {
      await tick();
      const trouve = documents.find((d) => correspond(d, filtre));
      const copie = trouve ? cloner(trouve) : null;
      apresLecture();
      return copie;
    },
    async findOneAndUpdate(filtre, maj) {
      await tick();
      const trouve = documents.find((d) => correspond(d, filtre));
      let resultat = null;
      if (trouve) {
        appliquerMaj(trouve, maj);
        resultat = cloner(trouve);
      }
      apresLecture();
      return resultat;
    },
    async updateOne(filtre, maj) {
      await tick();
      const trouve = documents.find((d) => correspond(d, filtre));
      if (trouve) appliquerMaj(trouve, maj);
      return { matchedCount: trouve ? 1 : 0, modifiedCount: trouve ? 1 : 0 };
    },
  };
}

// Boutiques : seules les opérations du code testé sont gérées. La réservation et la restitution du stock ciblent un
// article par son identifiant (filtre $elemMatch) et incrémentent articles.$.stock, comme MongoDB.
function collectionBoutiques() {
  const documents = [];
  return {
    documents,
    findOne(filtre) {
      const trouve = documents.find((d) => d.serverID === filtre.serverID);
      return { lean: async () => (trouve ? cloner(trouve) : null) };
    },
    async updateOne(filtre, maj) {
      await tick();
      const doc = documents.find((d) => d.serverID === filtre.serverID);
      const condition = filtre.articles?.$elemMatch ?? {};
      const cible = doc?.articles.find(
        (a) =>
          a.articleID === condition.articleID && (condition.stock === undefined || a.stock > condition.stock.$gt)
      );
      if (!cible) return { matchedCount: 0, modifiedCount: 0 };
      for (const [champ, valeur] of Object.entries(maj.$inc ?? {})) {
        cible[champ.replace("articles.$.", "")] += valeur;
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

const Utilisateurs = collectionUtilisateurs();
const Boutiques = collectionBoutiques();
remplacer("models/experience.js", Utilisateurs);
remplacer("models/boutique.js", Boutiques);
remplacer("bingoFunctions.js", { ajouterXPUtilisateur: async () => true });
remplacer("utils/journalBoutique.js", { journaliserAchat: () => {} });

const { gererBoutique, construireVitrine } = require(path.join(RACINE, "utils", "boutique.js"));
const { etatPour, prixActuel, validerStockPromo } = require(path.join(RACINE, "utils", "boutiqueCatalogue.js"));
// Les Falconix du serveur se lisent avant chaque achat : sans réglage, ils restent actifs (et sans base, pas d'attente).
require(path.join(RACINE, "utils", "configServeur.js")).configServeur = async () => null;

// ---------------------------------------------------------------------------------------------------------------
// Serveur, membre et interactions factices
// ---------------------------------------------------------------------------------------------------------------

const membreFaux = { roles: { add: async () => {}, remove: async () => {} } };
const serveurFaux = {
  id: SERVEUR,
  iconURL: () => null,
  roles: { cache: new Map([["R1", { id: "R1", name: "Rôle VIP" }]]), fetch: async () => null },
  members: { fetch: async () => membreFaux },
};
const bot = { guilds: { cache: new Map([[SERVEUR, serveurFaux]]) } };
const ROLES_DE_BASE = [...serveurFaux.roles.cache.entries()];

// Boutique de test : un jeton (prix plein 2,5), un exemplaire unique (stock 1) et un rôle à stock 1.
function nouvelleBoutique() {
  const base = { serverID: SERVEUR, dureeHeures: 0, valeur: 1, roleID: null, actif: true, description: "", promoPourcentage: null, promoFinLe: null };
  return {
    serverID: SERVEUR,
    titre: "Test",
    imageURL: null,
    articles: [
      { ...base, articleID: "jeton", nom: "Jeton", emoji: "🎟️", type: "jeton_rattrapage", prix: 2.5, stock: null },
      { ...base, articleID: "unique", nom: "Édition limitée", emoji: "💎", type: "jeton_rattrapage", prix: 1, stock: 1 },
      { ...base, articleID: "role", nom: "Rôle prestige", emoji: "👑", type: "role_permanent", prix: 2.5, roleID: "R1", stock: 1 },
    ],
  };
}

const profil = (userID, falconix) => ({
  userID,
  serverID: SERVEUR,
  falconix,
  xp: 0,
  achats: [],
  boostXpJusqua: null,
  jetonsRattrapage: 0,
});

const doc = (userID) => Utilisateurs.documents.find((d) => d.userID === userID);
const article = (articleID) => Boutiques.documents[0].articles.find((a) => a.articleID === articleID);

function interactionAchat(id, articleID) {
  const messages = [];
  return {
    messages,
    user: { id, username: "Membre" },
    guild: serveurFaux,
    values: [articleID],
    customId: "BOUTIQUE_ACHAT",
    isButton: () => false,
    isStringSelectMenu: () => true,
    async deferUpdate() {},
    async editReply() {},
    async followUp(contenu) {
      messages.push(contenu.content);
    },
  };
}

async function acheter(id, articleID) {
  const interaction = interactionAchat(id, articleID);
  await gererBoutique(interaction, bot);
  return interaction;
}

// Promotion posée directement sur un article de la base factice.
function promoSur(articleID, pourcentage, finLe) {
  article(articleID).promoPourcentage = pourcentage;
  article(articleID).promoFinLe = finLe;
}

function preparer() {
  Utilisateurs.reinitialiser();
  Boutiques.documents.length = 0;
  Boutiques.documents.push(nouvelleBoutique());
  serveurFaux.roles.cache = new Map(ROLES_DE_BASE);
  journal = [];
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
  process.stdout.write("Stock\n");

  await test("le dernier exemplaire part, le suivant est refusé sans débit", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    Utilisateurs.ajouter(profil("B", 10));
    await acheter("A", "unique");
    const second = await acheter("B", "unique");
    assert.strictEqual(doc("A").falconix, 9);
    assert.strictEqual(doc("B").falconix, 10);
    assert.strictEqual(article("unique").stock, 0);
    assert.ok(second.messages.some((m) => m.includes("épuisé")), second.messages.join("\n"));
  });

  await test("deux achats simultanés du dernier exemplaire : un seul part", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    Utilisateurs.ajouter(profil("B", 10));
    await Promise.all([acheter("A", "unique"), acheter("B", "unique")]);
    const debites = ["A", "B"].filter((id) => doc(id).falconix === 9);
    assert.strictEqual(debites.length, 1, `débits : ${debites.join(", ") || "aucun"}`);
    assert.strictEqual(article("unique").stock, 0);
  });

  await test("solde changé entre la lecture et le débit : stock rendu, rien de débité", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    Utilisateurs.concurrence((documents) => {
      documents.find((d) => d.userID === "A").falconix = 0.1;
    });
    const interaction = await acheter("A", "unique");
    assert.strictEqual(doc("A").falconix, 0.1);
    assert.strictEqual(article("unique").stock, 1);
    assert.ok(interaction.messages.some((m) => m.includes("Ton solde a changé")), interaction.messages.join("\n"));
  });

  await test("effet impossible (rôle introuvable) : Falconix rendus et stock restitué", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    serveurFaux.roles.cache = new Map();
    const interaction = await acheter("A", "role");
    assert.strictEqual(doc("A").falconix, 10);
    assert.deepStrictEqual(doc("A").achats, []);
    assert.strictEqual(article("role").stock, 1);
    assert.ok(interaction.messages.some((m) => m.includes("tes Falconix t'ont été rendus")), interaction.messages.join("\n"));
  });

  process.stdout.write("Promotion\n");

  await test("promotion en cours : le prix payé est réduit", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    promoSur("jeton", 20, new Date(Date.now() + 24 * HEURE));
    await acheter("A", "jeton");
    assert.strictEqual(doc("A").falconix, 8); // 2,5 Falconix − 20 %
  });

  await test("promotion expirée : plein tarif", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    promoSur("jeton", 20, new Date(Date.now() - HEURE));
    await acheter("A", "jeton");
    assert.strictEqual(doc("A").falconix, 7.5);
  });

  await test("effet impossible pendant une promotion : on rembourse le prix payé, pas le prix plein", async () => {
    Utilisateurs.ajouter(profil("A", 10));
    promoSur("role", 40, new Date(Date.now() + 24 * HEURE)); // 2,5 − 40 % = 1,5
    serveurFaux.roles.cache = new Map();
    await acheter("A", "role");
    assert.strictEqual(doc("A").falconix, 10);
  });

  process.stdout.write("Vitrine et états\n");

  await test("vitrine : prix barré, réduction, reste du stock ; article épuisé non proposé", () => {
    promoSur("jeton", 20, new Date(Date.now() + 24 * HEURE));
    article("unique").stock = 0;
    const vitrine = construireVitrine({
      boutique: cloner(Boutiques.documents[0]),
      profil: profil("A", 10),
      guild: serveurFaux,
      maintenant: new Date(),
    });
    const description = vitrine.embeds[0].toJSON().description;
    assert.ok(description.includes("**2 Falconix** ~~2,5~~"), description);
    assert.ok(description.includes("−20 %"), description);
    assert.ok(description.includes("plus que 1"), description);
    assert.ok(description.includes("🚫 épuisé"), description);
    const valeurs = vitrine.components[0].toJSON().components[0].options.map((option) => option.value);
    assert.deepStrictEqual(valeurs, ["jeton", "role"]);
  });

  await test("état : stock nul indisponible, sans stock limité disponible", () => {
    const base = { type: "jeton_rattrapage", prix: 1, actif: true, articleID: "x", nom: "x" };
    assert.strictEqual(etatPour({ ...base, stock: 0 }, null).statut, "epuise");
    assert.strictEqual(etatPour({ ...base, stock: null }, null).disponible, true);
  });

  process.stdout.write("Prix et saisies\n");

  await test("prix payé : arrondi au millième, plancher à 0,001", () => {
    const maintenant = new Date();
    const fin = new Date(maintenant.getTime() + HEURE);
    assert.strictEqual(prixActuel({ prix: 0.25, promoPourcentage: 50, promoFinLe: fin }, maintenant), 0.125);
    assert.strictEqual(prixActuel({ prix: 0.001, promoPourcentage: 90, promoFinLe: fin }, maintenant), 0.001);
    assert.strictEqual(prixActuel({ prix: 2.5, promoPourcentage: null, promoFinLe: null }, maintenant), 2.5);
  });

  await test("saisies : vide = illimité / aucune, bornes et paires obligatoires", () => {
    assert.deepStrictEqual(validerStockPromo({ stock: "", pourcentage: "", duree: "" }), { stock: null, promo: null });
    assert.deepStrictEqual(validerStockPromo({ stock: "0", pourcentage: "", duree: "" }), { stock: 0, promo: null });
    assert.deepStrictEqual(validerStockPromo({ stock: "5", pourcentage: "20", duree: "48" }), {
      stock: 5,
      promo: { pourcentage: 20, dureeHeures: 48 },
    });
    assert.ok(validerStockPromo({ stock: "-1", pourcentage: "", duree: "" }).erreur);
    assert.ok(validerStockPromo({ stock: "2,5", pourcentage: "", duree: "" }).erreur);
    assert.ok(validerStockPromo({ stock: "", pourcentage: "20", duree: "" }).erreur);
    assert.ok(validerStockPromo({ stock: "", pourcentage: "", duree: "24" }).erreur);
    assert.ok(validerStockPromo({ stock: "", pourcentage: "0", duree: "24" }).erreur);
    assert.ok(validerStockPromo({ stock: "", pourcentage: "91", duree: "24" }).erreur);
    assert.ok(validerStockPromo({ stock: "", pourcentage: "20", duree: "721" }).erreur);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du stock et des promotions passent\n");
  }
})();
