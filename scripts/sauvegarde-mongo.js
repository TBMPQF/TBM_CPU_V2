// Sauvegarde de la base MongoDB : chaque collection est exportée dans un fichier <collection>.jsonl.gz, une ligne par
// document, au format Extended JSON canonique. Ce format garde les types BSON (ObjectId, dates, entiers 32 et 64 bits).
// Un fichier manifeste.json décrit la sauvegarde (base, date, nombre de documents) ; il ne contient aucun secret.
//
// Usage : MONGO_URI_SAUVEGARDE="mongodb://..." node scripts/sauvegarde-mongo.js [dossier]
//
// Restauration d'une collection (mongoimport, présent dans MongoDB Database Tools) :
//   gunzip -c users.jsonl.gz | mongoimport --uri "$URI" --db <base> --collection users
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { once } = require("events");
const { pipeline } = require("stream/promises");
const { BSON, MongoClient } = require("mongoose").mongo;

// Masque ce qui ressemble à une URI de connexion (identifiants compris) avant d'afficher un message d'erreur.
function masquerUri(texte) {
  return String(texte).replace(/mongodb(\+srv)?:\/\/[^\s'"`]+/gi, "mongodb://[masqué]");
}

// Les vues et les collections système ne sont pas exportées : une vue n'a pas de données propres.
async function listerCollections(db) {
  const infos = await db.listCollections({}, { nameOnly: true }).toArray();
  return infos
    .filter((info) => info.type !== "view" && !info.name.startsWith("system."))
    .map((info) => info.name)
    .sort();
}

// Écrit une collection dans son fichier. Les documents sont lus par lots du curseur : la mémoire ne dépend pas de la taille
// de la collection. Une erreur en cours de route est relevée, le fichier partiel reste pour diagnostic.
async function exporterCollection(db, nom, dossier) {
  const chemin = path.join(dossier, `${nom}.jsonl.gz`);
  const gzip = zlib.createGzip();
  const ecriture = pipeline(gzip, fs.createWriteStream(chemin));
  ecriture.catch(() => {}); // l'erreur est relevée par le await ci-dessous, pas ici

  let documents = 0;
  try {
    for await (const document of db.collection(nom).find({})) {
      documents++;
      if (!gzip.write(BSON.EJSON.stringify(document, { relaxed: false }) + "\n")) {
        await once(gzip, "drain");
      }
    }
    gzip.end();
    await ecriture;
  } catch (erreur) {
    gzip.destroy();
    await ecriture.catch(() => {});
    throw erreur;
  }
  return { nom, documents, octets: fs.statSync(chemin).size };
}

// Exporte toutes les collections de la base dans `dossier` et écrit le manifeste. Renvoie le manifeste.
async function sauvegarderBase(db, dossier) {
  fs.mkdirSync(dossier, { recursive: true });
  const collections = [];
  for (const nom of await listerCollections(db)) {
    collections.push(await exporterCollection(db, nom, dossier));
  }
  const manifeste = {
    base: db.databaseName,
    date: new Date().toISOString(),
    collections,
  };
  fs.writeFileSync(path.join(dossier, "manifeste.json"), JSON.stringify(manifeste, null, 2) + "\n");
  return manifeste;
}

async function principal() {
  const uri = process.env.MONGO_URI_SAUVEGARDE;
  if (!uri) {
    console.error("MONGO_URI_SAUVEGARDE est absente : aucune sauvegarde faite.");
    process.exitCode = 1;
    return;
  }

  const dossier = process.argv[2] ?? "sauvegarde";
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 30000 });
  try {
    await client.connect();
    const manifeste = await sauvegarderBase(client.db(), dossier);
    const documents = manifeste.collections.reduce((total, c) => total + c.documents, 0);
    console.log(
      `Sauvegarde de « ${manifeste.base} » : ${manifeste.collections.length} collection(s), ${documents} document(s), dans ${dossier}`
    );
  } catch (erreur) {
    console.error(`Sauvegarde échouée : ${masquerUri(erreur?.message ?? erreur)}`);
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => {});
  }
}

if (require.main === module) {
  principal();
}

module.exports = { sauvegarderBase, exporterCollection, listerCollections, masquerUri };
