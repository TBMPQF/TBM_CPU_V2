"use strict";
// Tests des favoris de musique (❤️ et « -playlist ») : utils/musique/favoris.js, et index du modèle musiqueFavori.js.
// Aucun réseau : la base est remplacée par un faux qui suit le même contrat (exists, findOneAndDelete, create, erreur 11000).
// Lancement : node tests/test-favoris-musique.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const favoris = require(path.join(RACINE, "utils", "musique", "favoris.js"));

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

const chanson = {
  id: "dQw4w9WgXcQ",
  name: "Artiste - Titre",
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  duration: 215,
  thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  uploader: { name: "Artiste" },
};

// Faux modèle : exists, findOneAndDelete et create comme Mongoose, avec une erreur de création au choix.
function fauxFavori(initiaux = [], { erreurCreation = null } = {}) {
  const documents = [...initiaux];
  const correspond = (filtre) => (d) => d.serverId === filtre.serverId && d.songKey === filtre.songKey;
  return {
    documents,
    exists: async (filtre) => (documents.some(correspond(filtre)) ? { _id: "favori" } : null),
    findOneAndDelete: async (filtre) => {
      const index = documents.findIndex(correspond(filtre));
      return index === -1 ? null : documents.splice(index, 1)[0];
    },
    create: async (doc) => {
      if (erreurCreation) throw erreurCreation;
      documents.push(doc);
      return doc;
    },
  };
}

test("-playlist lance dans l'ordre ; « melange » ou « shuffle » mélangent ; casse et accents ignorés", () => {
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist"), { melange: false });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("  -PLAYLIST  "), { melange: false });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist melange"), { melange: true });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist Mélange"), { melange: true });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist shuffle"), { melange: true });
});

test("une autre option est signalée ; un autre message reste une recherche", () => {
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist truc"), { invalide: true });
  assert.strictEqual(favoris.lireCommandePlaylist("makina time"), null);
  assert.strictEqual(favoris.lireCommandePlaylist("-playlistx"), null);
  assert.strictEqual(favoris.lireCommandePlaylist("-playlists melange"), null);
});

test("melangerListe garde tous les éléments et ne modifie pas la liste d'origine", () => {
  const origine = [1, 2, 3, 4, 5];
  const melangee = favoris.melangerListe(origine);
  assert.deepStrictEqual([...melangee].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(origine, [1, 2, 3, 4, 5]);
});

test("melangerListe applique Fisher-Yates : tirage fixe, résultat prévisible", () => {
  // Tirage toujours 0 : chaque élément passe en tête à tour de rôle.
  assert.deepStrictEqual(favoris.melangerListe([1, 2, 3, 4], () => 0), [2, 3, 4, 1]);
  // Tirage proche de 1 : chaque élément reste à sa place.
  assert.deepStrictEqual(favoris.melangerListe([1, 2, 3, 4], () => 0.9999), [1, 2, 3, 4]);
});

test("versFavori garde ce qu'il faut pour relancer la musique", () => {
  assert.deepStrictEqual(favoris.versFavori(chanson), {
    songKey: "dQw4w9WgXcQ",
    songId: "dQw4w9WgXcQ",
    title: "Artiste - Titre",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    duration: 215,
    thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    uploader: "Artiste",
  });
});

test("versInfoFavori rend une musique relançable : même identifiant, même titre, même adresse", () => {
  const info = favoris.versInfoFavori(favoris.versFavori(chanson));
  assert.strictEqual(info.id, chanson.id);
  assert.strictEqual(info.title, chanson.name);
  assert.strictEqual(info.webpage_url, chanson.url);
});

test("basculerFavori : une musique non aimée est ajoutée au serveur, puis retirée au clic suivant", async () => {
  const modele = fauxFavori();
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", chanson), "ajoute");
  assert.equal(modele.documents.length, 1);
  assert.deepStrictEqual(
    { serverId: modele.documents[0].serverId, songKey: modele.documents[0].songKey },
    { serverId: "S1", songKey: "dQw4w9WgXcQ" }
  );
  assert.equal("userId" in modele.documents[0], false, "le favori n'est pas propre à une personne");
  assert.ok(modele.documents[0].addedAt instanceof Date, "la date d'ajout est gardée");
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", chanson), "retire");
  assert.equal(modele.documents.length, 0);
});

test("estAimee suit l'état du serveur : vrai après l'ajout, faux après le retrait", async () => {
  const modele = fauxFavori();
  assert.strictEqual(await favoris.estAimee(modele, "S1", chanson), false);
  await favoris.basculerFavori(modele, "S1", chanson);
  assert.strictEqual(await favoris.estAimee(modele, "S1", chanson), true);
  assert.strictEqual(await favoris.estAimee(modele, "S2", chanson), false, "un autre serveur n'est pas concerné");
  await favoris.basculerFavori(modele, "S1", chanson);
  assert.strictEqual(await favoris.estAimee(modele, "S1", chanson), false);
});

test("basculerFavori : un favori est propre à chaque serveur", async () => {
  const modele = fauxFavori();
  await favoris.basculerFavori(modele, "S1", chanson);
  assert.strictEqual(await favoris.basculerFavori(modele, "S2", chanson), "ajoute", "autre serveur : nouveau favori");
  assert.equal(modele.documents.length, 2);
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", chanson), "retire", "le serveur S1 n'est pas touché par S2");
  assert.equal(modele.documents.length, 1);
});

test("basculerFavori : un clic simultané (erreur 11000) ne crée pas de doublon et ne fait pas d'erreur", async () => {
  const erreur = Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
  const modele = fauxFavori([], { erreurCreation: erreur });
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", chanson), "ajoute");
});

test("basculerFavori : une autre erreur de la base remonte à l'appelant", async () => {
  const modele = fauxFavori([], { erreurCreation: new Error("base indisponible") });
  await assert.rejects(() => favoris.basculerFavori(modele, "S1", chanson), /base indisponible/);
});

test("le modèle : une seule musique par serveur (index unique), aucun champ par personne, collection dédiée", () => {
  const Favori = require(path.join(RACINE, "models", "musiqueFavori.js"));
  const index = Favori.schema.indexes().find(([champs]) => champs.serverId === 1 && champs.songKey === 1 && Object.keys(champs).length === 2);
  assert.ok(index, "index serverId + songKey absent");
  assert.strictEqual(index[1].unique, true);
  assert.equal(Favori.schema.path("userId"), undefined, "aucun champ par personne");
  assert.equal(Favori.collection.collectionName, "Musique Favoris Serveur");
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    try {
      await fonction();
      console.log(`✔ ${nom}`);
    } catch (erreur) {
      echecs += 1;
      console.log(`✘ ${nom}\n   ${erreur.message}`);
    }
  }
  console.log(echecs ? `\n${echecs} échec(s) sur ${tests.length}.` : `\nTous les tests passent (${tests.length}).`);
  if (echecs) process.exitCode = 1;
}

executerTests();
