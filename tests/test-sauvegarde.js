// Sauvegarde MongoDB (scripts/sauvegarde-mongo.js) sur une base factice, sans serveur. L'export d'une vraie base, relu
// par Mongoose, est testé dans tests/test-mongo.js.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { BSON } = require("mongoose").mongo;
const { sauvegarderBase, masquerUri } = require("../scripts/sauvegarde-mongo");

const { ObjectId } = BSON;

// Curseur factice : itérable comme celui du driver. `echecApres` interrompt la lecture à ce rang.
function curseurFactice(documents, echecApres = null) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let rang = 0; rang < documents.length; rang++) {
        if (rang === echecApres) throw new Error("curseur interrompu");
        yield documents[rang];
      }
    },
  };
}

// Base factice : `collections` associe un nom à { documents, vue?, echecApres? }.
function baseFactice(collections) {
  return {
    databaseName: "tbm-test",
    listCollections() {
      return {
        toArray: async () =>
          Object.entries(collections).map(([name, c]) => ({ name, type: c.vue ? "view" : "collection" })),
      };
    },
    collection(nom) {
      return { find: () => curseurFactice(collections[nom].documents, collections[nom].echecApres ?? null) };
    },
  };
}

// Lit un fichier .jsonl.gz et renvoie ses lignes décodées. Le mode canonique (relaxed: false) rend les types exacts :
// un entier 64 bits redevient un Long, et non un nombre JavaScript.
function lireExport(dossier, nom) {
  const contenu = zlib.gunzipSync(fs.readFileSync(path.join(dossier, `${nom}.jsonl.gz`))).toString("utf8");
  return contenu
    .split("\n")
    .filter((ligne) => ligne.length > 0)
    .map((ligne) => BSON.EJSON.parse(ligne, { relaxed: false }));
}

let echecs = 0;
async function test(nom, fonction) {
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), "sauvegarde-test-"));
  process.stdout.write("Sauvegarde MongoDB\n");

  try {
    const idUn = new ObjectId();
    const idDeux = new ObjectId();
    const documentsUsers = [
      { _id: idUn, pseudo: "Alpha", arrivee: new Date("2024-01-02T03:04:05Z"), xp: 12 },
      { _id: idDeux, pseudo: "Beta", arrivee: new Date("2025-06-07T08:09:10Z"), xp: 3 },
    ];

    await test("chaque collection devient un fichier, une ligne par document, types BSON conservés", async () => {
      const dossier = path.join(racine, "types");
      await sauvegarderBase(baseFactice({ users: { documents: documentsUsers } }), dossier);
      const lignes = lireExport(dossier, "users");
      assert.strictEqual(lignes.length, 2);
      assert.ok(lignes[0]._id instanceof ObjectId, "l'identifiant doit rester un ObjectId");
      assert.strictEqual(lignes[0]._id.toHexString(), idUn.toHexString());
      assert.ok(lignes[1].arrivee instanceof Date, "la date doit rester une date");
      assert.strictEqual(lignes[1].arrivee.toISOString(), "2025-06-07T08:09:10.000Z");
      assert.strictEqual(lignes[0].pseudo, "Alpha");
    });

    await test("les vues et les collections système ne sont pas exportées", async () => {
      const dossier = path.join(racine, "vues");
      const manifeste = await sauvegarderBase(
        baseFactice({
          users: { documents: documentsUsers },
          vue_users: { vue: true, documents: [] },
          "system.profile": { documents: [] },
        }),
        dossier
      );
      assert.deepStrictEqual(manifeste.collections.map((c) => c.nom), ["users"]);
      assert.ok(!fs.existsSync(path.join(dossier, "vue_users.jsonl.gz")));
      assert.ok(!fs.existsSync(path.join(dossier, "system.profile.jsonl.gz")));
    });

    await test("une collection vide donne un fichier vide et un compte à zéro", async () => {
      const dossier = path.join(racine, "vide");
      const manifeste = await sauvegarderBase(baseFactice({ warns: { documents: [] } }), dossier);
      assert.strictEqual(manifeste.collections[0].documents, 0);
      assert.deepStrictEqual(lireExport(dossier, "warns"), []);
    });

    await test("le manifeste décrit la base et les comptes, et ne contient aucune URI", async () => {
      const dossier = path.join(racine, "manifeste");
      await sauvegarderBase(baseFactice({ users: { documents: documentsUsers } }), dossier);
      const texte = fs.readFileSync(path.join(dossier, "manifeste.json"), "utf8");
      const manifeste = JSON.parse(texte);
      assert.strictEqual(manifeste.base, "tbm-test");
      assert.strictEqual(manifeste.collections[0].documents, 2);
      assert.ok(manifeste.collections[0].octets > 0);
      assert.ok(!texte.includes("mongodb://") && !texte.includes("mongodb+srv://"));
    });

    await test("une erreur en cours d'export est remontée à l'appelant", async () => {
      const dossier = path.join(racine, "erreur");
      await assert.rejects(
        sauvegarderBase(baseFactice({ users: { documents: documentsUsers, echecApres: 1 } }), dossier),
        /curseur interrompu/
      );
    });

    await test("un entier 64 bits reste un entier 64 bits à la relecture", async () => {
      const dossier = path.join(racine, "entiers");
      const document = { _id: idUn, compteur: BSON.Long.fromNumber(7) };
      await sauvegarderBase(baseFactice({ compteurs: { documents: [document] } }), dossier);
      const [relu] = lireExport(dossier, "compteurs");
      assert.ok(BSON.Long.isLong(relu.compteur), "le compteur doit rester un Long");
      assert.strictEqual(relu.compteur.toNumber(), 7);
    });

    await test("masquerUri masque l'URI, identifiants compris, dans un message d'erreur", () => {
      const texte = masquerUri("connexion refusée pour mongodb+srv://sauvegarde:motdepasse@cluster.example.net/tbm");
      assert.ok(texte.includes("mongodb://[masqué]"));
      assert.ok(!texte.includes("motdepasse"));
      assert.ok(!texte.includes("cluster.example.net"));
    });
  } finally {
    fs.rmSync(racine, { recursive: true, force: true });
  }

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) de sauvegarde en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests de sauvegarde passent\n");
  }
})();
