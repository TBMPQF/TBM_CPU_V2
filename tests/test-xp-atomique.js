"use strict";
// Tests des chemins d'XP et de Falconix rendus atomiques : chifoumi, bingo (XP et Falconix) et boutique.
// Lancement : node tests/test-xp-atomique.js (depuis la racine du dépôt). Aucun réseau ni base de données :
// les modèles, le canevas et la mise à niveau sont remplacés. La base factice exécute chaque opération d'un bloc,
// comme MongoDB ; « concurrence » simule un gain ou un débit venu d'un autre message, juste après une lecture.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const SERVEUR = "S1";

// Le chifoumi programme l'effacement de son image dans 30 s : ce délai est raccourci pour ne pas attendre.
const vraiSetTimeout = global.setTimeout;
global.setTimeout = (fonction, delai, ...args) =>
  delai >= 1000 ? { unref() {} } : vraiSetTimeout(fonction, delai, ...args);

// Avertissements et erreurs de la console : notés, pour que les refus et annulations attendus restent silencieux.
let journal = [];
console.warn = (...args) => journal.push(args.map(String).join(" "));
console.error = (...args) => journal.push(args.map(String).join(" "));

// Remplace un module du dépôt par un faux dans le cache : le code testé le reçoit à son require.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// Idem pour un paquet installé (ici le canevas, dont le binaire natif n'est pas nécessaire aux tests).
function remplacerPaquet(nom, faux) {
  const fichier = require.resolve(nom, { paths: [RACINE] });
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// ---------------------------------------------------------------------------------------------------------------
// Base factice
// ---------------------------------------------------------------------------------------------------------------

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Copie profonde qui conserve les dates (les comparaisons et les écritures en dépendent).
function cloner(valeur) {
  if (valeur instanceof Date) return new Date(valeur.getTime());
  if (Array.isArray(valeur)) return valeur.map(cloner);
  if (valeur && typeof valeur === "object") {
    return Object.fromEntries(Object.entries(valeur).map(([cle, v]) => [cle, cloner(v)]));
  }
  return valeur;
}

function egaux(a, b) {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (a && b && typeof a === "object" && typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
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

// Mises à jour utilisées par le code testé : $inc, $set, $push et $pull.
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

// Collection factice. Une lecture renvoie une copie, comme la base. « concurrence » programme une écriture venue
// d'ailleurs, exécutée juste après la prochaine lecture : une écriture absolue la fait alors disparaître.
function collectionFactice() {
  const documents = [];
  let attente = [];

  const apresLecture = () => {
    const fonctions = attente;
    attente = [];
    fonctions.forEach((fonction) => fonction(documents));
  };

  // Document lu : save() ne réécrit que les champs modifiés, avec la valeur lue (comme Mongoose).
  const lecture = (document) => {
    const copie = cloner(document);
    const lu = cloner(document);
    copie.save = async () => {
      for (const champ of Object.keys(copie)) {
        if (champ !== "save" && !egaux(copie[champ], lu[champ])) document[champ] = cloner(copie[champ]);
      }
      return copie;
    };
    return copie;
  };

  async function lire(filtre) {
    await tick();
    const trouve = documents.find((d) => correspond(d, filtre));
    const resultat = trouve ? lecture(trouve) : null;
    apresLecture();
    return resultat;
  }

  return {
    documents,
    ajouter(document) {
      documents.push(document);
      return document;
    },
    concurrence(fonction) {
      attente.push(fonction);
    },
    reinitialiser() {
      documents.length = 0;
      attente = [];
    },
    findOne(filtre) {
      const promesse = lire(filtre);
      promesse.lean = () =>
        promesse.then((d) => (d ? Object.fromEntries(Object.entries(d).filter(([cle]) => cle !== "save")) : null));
      return promesse;
    },
    async findOneAndUpdate(filtre, maj, options = {}) {
      await tick();
      const trouve = documents.find((d) => correspond(d, filtre));
      let resultat = null;
      if (trouve) {
        const avant = cloner(trouve);
        appliquerMaj(trouve, maj);
        resultat = options.returnDocument === 'after' ? cloner(trouve) : avant;
      }
      apresLecture();
      return resultat;
    },
    async updateOne(filtre, maj) {
      await tick();
      const trouve = documents.find((d) => correspond(d, filtre));
      if (trouve) appliquerMaj(trouve, maj);
      return { acknowledged: true, matchedCount: trouve ? 1 : 0, modifiedCount: trouve ? 1 : 0 };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Faux modules
// ---------------------------------------------------------------------------------------------------------------

const Utilisateurs = collectionFactice();
remplacer("models/experience.js", Utilisateurs);

// Articles de la boutique de test : un de chaque type traité ici.
const ARTICLES = [
  { articleID: "rp", nom: "Rôle prestige", emoji: "👑", type: "role_permanent", prix: 100, valeur: 1, dureeHeures: 0, roleID: "R1", actif: true, description: "" },
  { articleID: "rt", nom: "Couleur", emoji: "🎨", type: "role_temporaire", prix: 50, valeur: 1, dureeHeures: 24, roleID: "R2", actif: true, description: "" },
  { articleID: "bx", nom: "Boost", emoji: "⚡", type: "boost_xp", prix: 80, valeur: 2, dureeHeures: 1, roleID: null, actif: true, description: "" },
  { articleID: "cf", nom: "Coffre", emoji: "🎁", type: "coffre", prix: 30, valeur: 300, dureeHeures: 0, roleID: null, actif: true, description: "" },
];
const configurationBoutique = { serverID: SERVEUR, titre: "Boutique de test", imageURL: null, articles: ARTICLES };
remplacer("models/boutique.js", { findOne: () => ({ lean: async () => configurationBoutique }) });
remplacer("models/bingo.js", { find: async () => [], findOne: async () => null, updateOne: async () => ({}) });
remplacer("models/serverConfig.js", { findOne: async () => null, updateOne: async () => ({}) });
remplacer("models/messageRandom.js", { bingoGagnant: ["<NUMERO>"], bingoPerdant: ["<NUMERO>"] });

// Mise à niveau : chaque appel est noté, arguments compris, sans effet.
const appelsNiveau = [];
remplacer("models/levelUp.js", (...args) => {
  appelsNiveau.push(args);
});

// Canevas : le rendu n'est pas testé ici, seul l'envoi du chifoumi compte.
const contexteFaux = { fillStyle: "", font: "", fillRect() {}, fillText() {}, drawImage() {} };
remplacerPaquet("@napi-rs/canvas", {
  createCanvas: (largeur, hauteur) => ({
    width: largeur,
    height: hauteur,
    getContext: () => contexteFaux,
    encode: async () => Buffer.from("png"),
  }),
  loadImage: async () => ({}),
});

// Modules testés : chargés après leurs faux.
const bingo = require(path.join(RACINE, "bingoFunctions.js"));
const chifoumi = require(path.join(RACINE, "commands", "fun", "chifoumi.js"));
const { gererBoutique } = require(path.join(RACINE, "utils", "boutique.js"));
const { ajouterXPUtilisateur, ajouterFalconixUtilisateur } = bingo;

// Serveur factice : rôles, membre et bot. Les ajouts de rôle sont notés.
const ROLES = [
  ["R1", { id: "R1", name: "Rôle VIP" }],
  ["R2", { id: "R2", name: "Couleur" }],
];
const ajoutsRoles = [];
const membreFaux = {
  roles: {
    add: async (role) => {
      ajoutsRoles.push(role.id);
    },
    remove: async () => {},
  },
};
const serveurFaux = {
  id: SERVEUR,
  iconURL: () => null,
  roles: { cache: new Map(ROLES), fetch: async () => null },
  members: { fetch: async () => membreFaux },
};
const bot = { guilds: { cache: new Map([[SERVEUR, serveurFaux]]) } };

// Interaction factice du chifoumi : les réponses sont notées.
function interactionChifoumi(id, choix, mise) {
  const reponses = [];
  return {
    reponses,
    user: { id, username: "Joueur" },
    guild: serveurFaux,
    options: { getString: () => choix, getInteger: () => mise },
    async reply(contenu) {
      reponses.push(contenu);
    },
    async deferReply() {},
    async editReply(contenu) {
      reponses.push(contenu);
      return { delete: async () => {} };
    },
  };
}

// Interaction factice d'un achat : les messages éphémères sont notés.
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

// Profil d'un membre tel que la base le stocke.
function profil(userID, champs = {}) {
  return { userID, serverID: SERVEUR, xp: 0, falconix: 0, achats: [], boostXpJusqua: null, jetonsRattrapage: 0, ...champs };
}

const doc = (id) => Utilisateurs.documents.find((d) => d.userID === id);

let compteur = 0;
const nouvelId = () => `U${++compteur}`;

// Remplace Math.random par une valeur fixe le temps de la fonction : tirages déterministes.
async function avecHasard(valeur, fonction) {
  const original = Math.random;
  Math.random = () => valeur;
  try {
    return await fonction();
  } finally {
    Math.random = original;
  }
}

function preparerTest() {
  Utilisateurs.reinitialiser();
  appelsNiveau.length = 0;
  ajoutsRoles.length = 0;
  serveurFaux.roles.cache = new Map(ROLES);
  journal = [];
}

let echecs = 0;
async function test(nom, fonction) {
  preparerTest();
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  process.stdout.write("Chifoumi : mise en XP\n");

  await test("victoire : l'XP gagnée est ajoutée en une opération, avec mise à niveau atomique", () =>
    avecHasard(0.9, async () => {
      const id = nouvelId();
      Utilisateurs.ajouter(profil(id, { xp: 100 }));
      await chifoumi.execute(interactionChifoumi(id, "pierre", 50));
      assert.strictEqual(doc(id).xp, 150);
      assert.strictEqual(appelsNiveau.length, 1);
      assert.ok(appelsNiveau[0][3]?.gainAtomique === true, "la mise à niveau doit être atomique");
    }));

  await test("défaite : la mise est retirée", () =>
    avecHasard(0.1, async () => {
      const id = nouvelId();
      Utilisateurs.ajouter(profil(id, { xp: 100 }));
      await chifoumi.execute(interactionChifoumi(id, "pierre", 50));
      assert.strictEqual(doc(id).xp, 50);
    }));

  await test("mise négative refusée : aucune XP gagnée, même en cas de défaite", () =>
    avecHasard(0.1, async () => {
      const id = nouvelId();
      Utilisateurs.ajouter(profil(id, { xp: 100 }));
      const interaction = interactionChifoumi(id, "pierre", -50);
      await chifoumi.execute(interaction);
      assert.strictEqual(doc(id).xp, 100);
      assert.ok(interaction.reponses.some((r) => String(r).includes("La mise doit être entre 5 et 1000 XP")));
      assert.strictEqual(appelsNiveau.length, 0);
    }));

  await test("mise hors bornes refusée ; 1000 XP (plafond) acceptée", () =>
    avecHasard(0.1, async () => {
      const refusee = nouvelId();
      Utilisateurs.ajouter(profil(refusee, { xp: 2000 }));
      await chifoumi.execute(interactionChifoumi(refusee, "pierre", 1001));
      assert.strictEqual(doc(refusee).xp, 2000);

      const acceptee = nouvelId();
      Utilisateurs.ajouter(profil(acceptee, { xp: 2000 }));
      await chifoumi.execute(interactionChifoumi(acceptee, "pierre", 1000));
      assert.strictEqual(doc(acceptee).xp, 1000);
    }));

  await test("mise supérieure au solde : refusée, aucun débit", () =>
    avecHasard(0.1, async () => {
      const id = nouvelId();
      Utilisateurs.ajouter(profil(id, { xp: 30 }));
      const interaction = interactionChifoumi(id, "pierre", 50);
      await chifoumi.execute(interaction);
      assert.strictEqual(doc(id).xp, 30);
      assert.ok(interaction.reponses.some((r) => String(r).includes("XP insuffisant")));
    }));

  await test("gain concurrent pendant la partie : conservé", () =>
    avecHasard(0.9, async () => {
      const id = nouvelId();
      Utilisateurs.ajouter(profil(id, { xp: 100 }));
      Utilisateurs.concurrence((documents) => {
        documents.find((d) => d.userID === id).xp += 30;
      });
      await chifoumi.execute(interactionChifoumi(id, "pierre", 50));
      assert.strictEqual(doc(id).xp, 180);
    }));

  process.stdout.write("Bingo : XP et Falconix\n");

  await test("XP du bingo : ajoutée en une opération, mise à niveau atomique", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { xp: 100 }));
    assert.strictEqual(await ajouterXPUtilisateur(id, SERVEUR, 250, bot), true);
    assert.strictEqual(doc(id).xp, 350);
    assert.strictEqual(appelsNiveau.length, 1);
    assert.ok(appelsNiveau[0][3]?.gainAtomique === true, "la mise à niveau doit être atomique");
    assert.strictEqual(appelsNiveau[0][2], 350);
  });

  await test("XP du bingo : membre absent de la base, rien n'est créé ni mis à niveau", async () => {
    assert.strictEqual(await ajouterXPUtilisateur("absent", SERVEUR, 250, bot), false);
    assert.strictEqual(Utilisateurs.documents.length, 0);
    assert.strictEqual(appelsNiveau.length, 0);
  });

  await test("XP du bingo : gain concurrent conservé", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { xp: 100 }));
    Utilisateurs.concurrence((documents) => {
      documents.find((d) => d.userID === id).xp += 40;
    });
    await ajouterXPUtilisateur(id, SERVEUR, 250, bot);
    assert.strictEqual(doc(id).xp, 390);
  });

  await test("Falconix du bingo : montant ajouté en une opération et renvoyé", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 1 }));
    const montant = await avecHasard(0.5, () => ajouterFalconixUtilisateur(id, SERVEUR, 0, 0));
    assert.ok(Math.abs(montant - 0.00325) < 1e-9, `montant renvoyé : ${montant}`);
    assert.ok(Math.abs(doc(id).falconix - (1 + montant)) < 1e-9, `solde : ${doc(id).falconix}`);
  });

  await test("Falconix du bingo : débit concurrent (achat en boutique) conservé", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 10 }));
    Utilisateurs.concurrence((documents) => {
      documents.find((d) => d.userID === id).falconix -= 1;
    });
    const montant = await avecHasard(0.5, () => ajouterFalconixUtilisateur(id, SERVEUR, 0, 0));
    assert.ok(Math.abs(doc(id).falconix - (9 + montant)) < 1e-9, `solde : ${doc(id).falconix}`);
  });

  await test("Falconix du bingo : membre absent, renvoie null", async () => {
    assert.strictEqual(await ajouterFalconixUtilisateur("absent", SERVEUR, 0, 0), null);
  });

  process.stdout.write("Boutique : achats\n");

  await test("rôle permanent acheté deux fois en simultané : débité une seule fois", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500 }));
    const [premier, second] = await Promise.all([acheter(id, "rp"), acheter(id, "rp")]);
    assert.strictEqual(doc(id).falconix, 400);
    assert.strictEqual(doc(id).achats.length, 1);
    assert.strictEqual(ajoutsRoles.length, 1);
    assert.ok([...premier.messages, ...second.messages].some((m) => m.includes("Tu possèdes déjà cet article")));
  });

  await test("rôle temporaire : rôle attribué et échéance enregistrée", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500 }));
    const debut = Date.now();
    const interaction = await acheter(id, "rt");
    assert.strictEqual(doc(id).falconix, 450);
    const [achat] = doc(id).achats;
    assert.strictEqual(achat.articleID, "rt");
    const fin = new Date(achat.expireLe).getTime();
    assert.ok(fin >= debut + 24 * 3600e3 && fin <= Date.now() + 24 * 3600e3, `échéance : ${achat.expireLe}`);
    assert.deepStrictEqual(ajoutsRoles, ["R2"]);
    assert.ok(interaction.messages.some((m) => m.includes("actif pendant")));
  });

  await test("rôle introuvable sur le serveur : achat annulé, Falconix rendus", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500 }));
    serveurFaux.roles.cache = new Map();
    const interaction = await acheter(id, "rp");
    assert.strictEqual(doc(id).falconix, 500);
    assert.deepStrictEqual(doc(id).achats, []);
    assert.deepStrictEqual(ajoutsRoles, []);
    assert.ok(interaction.messages.some((m) => m.includes("tes Falconix t'ont été rendus")));
  });

  await test("coffre : XP créditée et annoncée", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500, xp: 10 }));
    const interaction = await avecHasard(0, () => acheter(id, "cf"));
    assert.strictEqual(doc(id).falconix, 470);
    assert.strictEqual(doc(id).xp, 11);
    assert.ok(interaction.messages.some((m) => m.includes("Le coffre contenait **1 XP**")));
  });

  await test("coffre : XP non créditée, achat annulé, Falconix rendus", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500, xp: 10 }));
    const original = bingo.ajouterXPUtilisateur;
    bingo.ajouterXPUtilisateur = async () => false;
    try {
      const interaction = await acheter(id, "cf");
      assert.strictEqual(doc(id).falconix, 500);
      assert.strictEqual(doc(id).xp, 10);
      assert.ok(interaction.messages.some((m) => m.includes("tes Falconix t'ont été rendus")));
    } finally {
      bingo.ajouterXPUtilisateur = original;
    }
  });

  await test("boost d'XP acheté deux fois en simultané : débité une seule fois", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 500 }));
    const [premier, second] = await Promise.all([acheter(id, "bx"), acheter(id, "bx")]);
    assert.strictEqual(doc(id).falconix, 420);
    assert.ok(doc(id).boostXpJusqua instanceof Date);
    assert.strictEqual(doc(id).boostXpMultiplicateur, 2);
    assert.ok([...premier.messages, ...second.messages].some((m) => m.includes("déjà actif")));
  });

  await test("Falconix insuffisants : refusé, rien de débité", async () => {
    const id = nouvelId();
    Utilisateurs.ajouter(profil(id, { falconix: 10 }));
    const interaction = await acheter(id, "rp");
    assert.strictEqual(doc(id).falconix, 10);
    assert.deepStrictEqual(doc(id).achats, []);
    assert.deepStrictEqual(ajoutsRoles, []);
    assert.ok(interaction.messages.some((m) => m.includes("Il te manque")));
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests de l'XP atomique passent\n");
  }
})();
