"use strict";
// Tests des fonctions de musique sorties de music.js : titres, liens, miniatures et doublons (utils/musique/titres.js),
// formulations et recherche de paroles (utils/musique/paroles.js). Aucun réseau : le client Genius est remplacé.
// Lancement : node tests/test-musique-titres.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const titres = require(path.join(RACINE, "utils", "musique", "titres.js"));
const paroles = require(path.join(RACINE, "utils", "musique", "paroles.js"));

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

test("les paroles cherchent le titre nettoyé puis les combinaisons artiste et titre", () => {
  assert.deepStrictEqual(paroles.parseArtistAndTitle({ name: "Artiste - Titre (Lyrics)", uploader: { name: "Chaîne" } }), {
    cleanedTitle: "Artiste - Titre", artistFromTitle: "Artiste", titleFromTitle: "Titre", uploader: "Chaîne",
  });
  const requetes = paroles.buildLyricsQueries({ name: "Artiste - Titre (Lyrics)", uploader: { name: "Chaîne" } });
  assert.deepStrictEqual(requetes.slice(0, 3), ["Artiste - Titre", "Artiste Titre", "Titre Artiste"]);
  assert.strictEqual(new Set(requetes).size, requetes.length, "pas de doublon dans les requêtes");
  assert.deepStrictEqual(paroles.buildLyricsQueries({ name: "Titre Seul" }), ["Titre Seul"]);
});

test("la recherche de paroles renvoie le premier texte trouvé", async () => {
  const client = { songs: { search: async () => [{ lyrics: async () => "Les paroles", fullTitle: "Artiste - Titre" }] } };
  assert.deepStrictEqual(await paroles.fetchLyricsWithFallbacks(["requete"], client), { text: "Les paroles", title: "Artiste - Titre" });
});

test("une recherche sans résultat ou en erreur donne null, sans exception", async () => {
  const vide = { songs: { search: async () => [] } };
  const panne = { songs: { search: async () => { throw new Error("réseau"); } } };
  assert.strictEqual(await paroles.fetchLyricsWithFallbacks(["a", "b"], vide), null);
  assert.strictEqual(await paroles.fetchLyricsWithFallbacks(["a"], panne), null);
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
