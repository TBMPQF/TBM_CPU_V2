"use strict";
// Tests de la suppression d'un article depuis le panneau admin de la boutique (utils/boutiqueAdmin.js). La suppression
// retire l'article sans réécrire toute la liste : un achat qui débite le stock d'un autre article pendant l'opération
// garde son débit. Lancement : node tests/test-boutique-admin.js (depuis la racine du dépôt). Aucun réseau ni base de
// données : le modèle Boutique et les modules liés sont remplacés par des faux.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const SERVEUR = "S1";

// Erreurs de la console : silencieuses, pour que les refus attendus ne polluent pas la sortie des tests.
console.error = () => {};

// Remplace un module du dépôt par un faux dans le cache : le code testé le reçoit à son require.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// Copie profonde qui conserve les dates.
function cloner(valeur) {
  if (valeur instanceof Date) return new Date(valeur.getTime());
  if (Array.isArray(valeur)) return valeur.map(cloner);
  if (valeur && typeof valeur === "object") {
    return Object.fromEntries(Object.entries(valeur).map(([cle, v]) => [cle, cloner(v)]));
  }
  return valeur;
}

// ---------------------------------------------------------------------------------------------------------------
// Modèle Boutique factice
// ---------------------------------------------------------------------------------------------------------------

// Une lecture (findOne) prend un instantané du document, comme MongoDB au moment de la requête. Le document lu possède
// une méthode save() qui réécrit toute la liste d'articles telle qu'elle a été lue, comme Mongoose quand on modifie la
// liste. Une action programmée pour une lecture s'exécute juste après son instantané : un achat concurrent débite alors
// le stock entre la lecture de l'admin et son écriture.
let documents = [];
let lectures = 0;
let apresLecture = new Map();

function documentLu(enregistre) {
  const instantane = cloner(enregistre);
  Object.defineProperty(instantane, "save", {
    value: async () => {
      const stocke = documents.find((d) => d.serverID === enregistre.serverID);
      stocke.articles = cloner(instantane.articles);
      return instantane;
    },
  });
  return instantane;
}

const Boutique = {
  findOne(filtre) {
    lectures += 1;
    const enregistre = documents.find((d) => d.serverID === filtre.serverID);
    const lue = enregistre ? documentLu(enregistre) : null;
    const action = apresLecture.get(lectures);
    if (action) {
      apresLecture.delete(lectures);
      action();
    }
    return {
      lean: async () => (lue ? cloner(lue) : null),
      then: (resoudre, rejeter) => Promise.resolve(lue).then(resoudre, rejeter),
    };
  },
  async updateOne(filtre, maj) {
    const enregistre = documents.find((d) => d.serverID === filtre.serverID);
    if (!enregistre) return { matchedCount: 0, modifiedCount: 0 };
    for (const [operateur, champs] of Object.entries(maj)) {
      if (operateur !== "$pull") throw new Error(`mise à jour non gérée dans le test : ${operateur}`);
      for (const [champ, condition] of Object.entries(champs)) {
        enregistre[champ] = enregistre[champ].filter(
          (element) => !Object.entries(condition).every(([cle, valeur]) => element[cle] === valeur)
        );
      }
    }
    return { matchedCount: 1, modifiedCount: 1 };
  },
};

remplacer("models/boutique.js", Boutique);
remplacer("models/experience.js", {});
remplacer("bingoFunctions.js", { ajouterXPUtilisateur: async () => true });
remplacer("utils/journalBoutique.js", { journaliserAchat: () => {} });

const { gererBoutiqueAdmin } = require(path.join(RACINE, "utils", "boutiqueAdmin.js"));

// ---------------------------------------------------------------------------------------------------------------
// Interactions et jeux de données
// ---------------------------------------------------------------------------------------------------------------

// Choix d'un article dans le menu « Supprimer un article » : l'identifiant de l'action est dans le customId.
function interactionSuppression(articleID) {
  const reponses = [];
  return {
    reponses,
    guild: { id: SERVEUR },
    memberPermissions: { has: () => true },
    customId: "BOUTIQUE_ADMIN_CHOIX|supprimer",
    values: [articleID],
    isButton: () => false,
    isStringSelectMenu: () => true,
    isRoleSelectMenu: () => false,
    isModalSubmit: () => false,
    update: async (payload) => {
      reponses.push(payload);
    },
    reply: async (payload) => {
      reponses.push(payload);
    },
    showModal: async () => {
      throw new Error("aucune fenêtre n'est attendue");
    },
  };
}

const base = { serverID: SERVEUR, dureeHeures: 0, valeur: 1, roleID: null, actif: true, description: "", promoPourcentage: null, promoFinLe: null };

// Boutique enregistrée : un jeton à stock limité (5) et un article illimité à retirer.
function preparer() {
  documents = [
    {
      serverID: SERVEUR,
      titre: "Test",
      imageURL: null,
      articles: [
        { ...base, articleID: "A", nom: "Jeton", emoji: "🎟️", type: "jeton_rattrapage", prix: 2.5, stock: 5 },
        { ...base, articleID: "B", nom: "Ancien article", emoji: "🗑️", type: "jeton_rattrapage", prix: 1, stock: null },
      ],
    },
  ];
  lectures = 0;
  apresLecture = new Map();
}

const articleEnregistre = (articleID) => documents[0].articles.find((a) => a.articleID === articleID);

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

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
  process.stdout.write("Suppression d'un article\n");

  // Lecture n° 2 : celle que la suppression fait pour écrire. Un achat prend un exemplaire du jeton juste après.
  await test("un achat qui débite le stock d'un autre article pendant la suppression garde son débit", async () => {
    apresLecture.set(2, () => {
      articleEnregistre("A").stock -= 1;
    });
    await gererBoutiqueAdmin(interactionSuppression("B"));
    assert.strictEqual(articleEnregistre("A").stock, 4, "le débit de l'achat a été écrasé par la suppression");
    assert.strictEqual(articleEnregistre("B"), undefined, "l'article supprimé est encore enregistré");
  });

  await test("le panneau réaffiché reprend la boutique relue, avec le stock après l'achat", async () => {
    apresLecture.set(2, () => {
      articleEnregistre("A").stock -= 1;
    });
    const interaction = interactionSuppression("B");
    await gererBoutiqueAdmin(interaction);
    assert.strictEqual(interaction.reponses.length, 1, "une seule réponse est attendue");
    const texte = JSON.stringify(interaction.reponses[0]);
    assert.ok(texte.includes("stock 4"), "le panneau n'affiche pas le stock relu");
    assert.ok(texte.includes("a été supprimé"), "la confirmation de suppression manque");
  });

  await test("sans concurrence, la suppression retire l'article et laisse les autres intacts", async () => {
    const interaction = interactionSuppression("B");
    await gererBoutiqueAdmin(interaction);
    assert.strictEqual(documents[0].articles.length, 1);
    assert.strictEqual(articleEnregistre("A").stock, 5);
    assert.strictEqual(articleEnregistre("A").nom, "Jeton");
    assert.ok(JSON.stringify(interaction.reponses[0]).includes("a été supprimé"));
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests de la suppression passent\n");
  }
})();
