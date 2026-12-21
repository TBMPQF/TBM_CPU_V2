"use strict";
// Tests des fonctions de musique sorties de music.js : titres, liens, miniatures, doublons et découpage
// « artiste - titre » (utils/musique/titres.js). Aucun réseau.
// Lancement : node tests/test-musique-titres.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const titres = require(path.join(RACINE, "utils", "musique", "titres.js"));

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

test("nettoyerTitre retire le bruit des clips", () => {
  assert.strictEqual(titres.nettoyerTitre("Artiste - Titre (Official Video) [HD]"), "Artiste - Titre");
});

test("une même chanson avec une étiquette de clip est reconnue comme doublon", () => {
  assert.strictEqual(titres.tooSimilarTitle("Artiste - Titre", "Artiste - Titre (Official Video)"), true);
});

test("deux chansons sans rapport ne sont pas des doublons", () => {
  assert.strictEqual(titres.tooSimilarTitle("Artiste - Titre", "Autre Groupe - Autre Chanson"), false);
});

test("un titre vide n'est jamais un doublon", () => {
  assert.strictEqual(titres.tooSimilarTitle("", "Artiste - Titre"), false);
});

test("la série d'un titre ignore les numéros de partie", () => {
  assert.strictEqual(titres.seriesKey("Artiste - Titre Part 2"), "artiste titre");
});

test("l'identifiant YouTube est lu dans un lien court, un lien long ou un objet", () => {
  assert.strictEqual(titres.canonicalSongId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.strictEqual(titres.canonicalSongId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.strictEqual(titres.canonicalSongId({ id: "abc123" }), "abc123");
});

test("la miniature retombe sur l'image par défaut sans information", () => {
  assert.strictEqual(titres.getSongThumb(null), titres.DEFAULT_THUMB);
  assert.strictEqual(titres.getSongThumb("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
});

test("une playlist est reconnue, un lien vers une vidéo dans une playlist ne l'est pas", () => {
  assert.strictEqual(titres.estPlaylist("https://www.youtube.com/playlist?list=PL123abc"), true);
  assert.strictEqual(titres.estPlaylist("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123abc"), false);
});

test("le nom d'artiste retire « - Topic » et « VEVO »", () => {
  assert.strictEqual(titres.nomArtiste("Artiste - Topic"), "Artiste");
  assert.strictEqual(titres.nomArtiste("ArtisteVEVO"), "Artiste");
  assert.strictEqual(titres.nomArtiste(""), null);
});

test("un live n'est pas considéré comme une version officielle", () => {
  assert.strictEqual(titres.looksLikeOfficialMusic("Artiste - Titre (Official Audio)"), true);
  assert.strictEqual(titres.looksLikeOfficialMusic("Artiste - Titre (Live at Paris)"), false);
});

test("la clé d'un morceau vient de son lien, sinon de son titre normalisé", () => {
  assert.strictEqual(titres.songKeyOf({ url: "https://youtu.be/dQw4w9WgXcQ" }), "dQw4w9WgXcQ");
  assert.strictEqual(titres.songKeyOf({ name: "Titre Test (Lyrics)" }), "titre test");
});

test("le titre se découpe en artiste et titre, sans le bruit du clip (AutoDJ)", () => {
  assert.deepStrictEqual(titres.parseArtistAndTitle({ name: "Artiste - Titre (Lyrics)", uploader: { name: "Chaîne" } }), {
    cleanedTitle: "Artiste - Titre", artistFromTitle: "Artiste", titleFromTitle: "Titre", uploader: "Chaîne",
  });
  assert.deepStrictEqual(titres.parseArtistAndTitle({ name: "Titre Seul" }), {
    cleanedTitle: "Titre Seul", artistFromTitle: null, titleFromTitle: null, uploader: null,
  });
});

test("le titre se lit « chanson - artiste » quand la chaîne qui publie est l'artiste (AutoDJ)", () => {
  assert.deepStrictEqual(titres.parseArtistAndTitle({ name: "la danse des canards - léman", uploader: { name: "Léman" } }), {
    cleanedTitle: "la danse des canards - léman", artistFromTitle: "léman", titleFromTitle: "la danse des canards", uploader: "Léman",
  });
});

test("« Artiste - Topic » désigne l'artiste ; un « Artiste - Titre » normal n'est pas inversé", () => {
  assert.strictEqual(titres.parseArtistAndTitle({ name: "la danse des canards - léman", uploader: { name: "Léman - Topic" } }).artistFromTitle, "léman");
  assert.strictEqual(titres.parseArtistAndTitle({ name: "Artiste - Titre", uploader: { name: "Artiste - Topic" } }).artistFromTitle, "Artiste");
});

test("les lettres accentuées restent dans les mots : « Léman » n'est pas réduit à « man »", () => {
  assert.deepStrictEqual(titres.tokensFromTitle("Léman - Petit poisson (Official Audio)"), ["léman", "petit", "poisson"]);
});

test("un titre de trois mots ou plus, présent en entier dans un autre titre, désigne la même chanson", () => {
  assert.strictEqual(titres.contientLaChanson("La danse des canards (Version longue)", "la danse des canards"), true);
  assert.strictEqual(titres.contientLaChanson("Léman - La danse des canards", "La danse des canards"), true);
  assert.strictEqual(titres.contientLaChanson("Léman - Petit poisson", "La danse des canards"), false);
  assert.strictEqual(titres.contientLaChanson("Groupe Dix - Chanson Deux", "Chanson Une"), false, "deux mots seulement : pas assez pour conclure");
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
