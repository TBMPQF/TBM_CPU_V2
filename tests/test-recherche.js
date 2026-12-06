"use strict";
// Tests de utils/recherche.js (recherche texte, cache, secours SoundCloud, lien) avec yt-dlp simulé.
// Lancement : npm test (ou node tests/test-recherche.js depuis la racine du dépôt).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FAKE_DIR = path.join(__dirname, "fake-recherche");
const LOG = path.join(os.tmpdir(), `tbm-recherche-${process.pid}.log`);
process.env.YTDLP_DIR = FAKE_DIR;
process.env.FAKE_LOG = LOG;
fs.chmodSync(path.join(FAKE_DIR, "yt-dlp"), 0o755);

const RACINE = process.env.RACINE || path.join(__dirname, "..");
const { rechercher, meilleurResultat, lireLien, nettoyerRequete, versInformations, raisonIndisponible, verifierRecherche } = require(path.join(RACINE, "utils/recherche.js"));
const { extracteurYtDlp } = require(path.join(RACINE, "utils/distube.js"));
const { Song } = require("distube");

// Résultats « à plat » de yt-dlp : un direct, un Short, deux vidéos normales et une entrée sans identifiant valide.
const FIXTURE = {
  _type: "playlist",
  entries: [
    { id: "SHORT000001", title: "Makina Time #shorts", duration: 40, channel: "Chaine A" },
    { id: "LIVE0000001", title: "Makina Time en direct", duration: null, is_live: true, channel: "Chaine L" },
    { id: "MAKINA00001", title: "Makina Time (Official Video)", duration: 215, channel: "Artiste M" },
    { id: "trop court", title: "Entrée invalide", duration: 100 },
    { id: "MAKINA00002", title: "Makina Time autre", duration: 180, channel: "Artiste N" },
  ],
};

const VARIABLES_FAUSSES = ["FAKE_YT_JSON", "FAKE_YT_ERREUR", "FAKE_SC_JSON", "FAKE_SC_ERREUR", "FAKE_LIEN_JSON", "FAKE_LIEN_ERREUR", "RECHERCHE_SOUNDCLOUD", "YTDLP_COOKIES"];
function reinitialiser() {
  for (const variable of VARIABLES_FAUSSES) delete process.env[variable];
  fs.rmSync(LOG, { force: true });
}
const lireAppels = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean) : []);

const tests = [];
const test = (nom, fn) => tests.push({ nom, fn });

test("recherche : requête nettoyée, drapeau --flat-playlist, liens YouTube construits", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  const resultats = await rechercher("  makina\n\ttime  ");
  const appels = lireAppels();
  assert.equal(appels.length, 1, appels.join("\n"));
  assert.ok(appels[0].includes("--flat-playlist"), appels[0]);
  assert.ok(appels[0].endsWith("ytsearch5:makina time"), appels[0]);
  assert.equal(resultats.length, 4, JSON.stringify(resultats));
  assert.ok(resultats.every((r) => /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(r.webpage_url)));
  assert.equal(resultats[0].extractor, "youtube");
});

test("cache : la même requête (espaces différents) n'appelle yt-dlp qu'une fois", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  await rechercher("cache test");
  await rechercher("  cache   test ");
  assert.equal(lireAppels().length, 1);
});

test("requêtes simultanées : un seul appel à yt-dlp", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  const [a, b] = await Promise.all([rechercher("simultane"), rechercher("simultane")]);
  assert.equal(lireAppels().length, 1);
  assert.deepEqual(a, b);
});

test("aucun résultat : tableau vide, sans erreur", async () => {
  reinitialiser();
  process.env.FAKE_YT_JSON = '{"_type":"playlist","entries":[]}';
  assert.deepEqual(await rechercher("rien du tout"), []);
});

test("texte vide : aucun appel à yt-dlp", async () => {
  reinitialiser();
  assert.deepEqual(await rechercher("   \n "), []);
  assert.equal(lireAppels().length, 0);
});

test("YouTube en erreur sans secours : l'erreur remonte", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  await assert.rejects(() => rechercher("erreur sans secours"), /Sign in/);
});

test("YouTube en erreur avec secours : SoundCloud prend le relais", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  process.env.FAKE_SC_JSON = JSON.stringify({
    _type: "playlist",
    entries: [{ id: 123, title: "Titre SC", webpage_url: "https://soundcloud.com/artiste/titre", duration: 150, uploader: "Artiste" }],
  });
  const resultats = await rechercher("secours soundcloud", { secours: true });
  assert.equal(resultats.length, 1);
  assert.equal(resultats[0].extractor, "soundcloud");
  assert.equal(resultats[0].webpage_url, "https://soundcloud.com/artiste/titre");
  assert.ok(lireAppels().some((a) => a.endsWith("scsearch5:secours soundcloud")), lireAppels().join("\n"));
});

test("RECHERCHE_SOUNDCLOUD=0 : pas de secours, l'erreur remonte", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  process.env.FAKE_SC_JSON = JSON.stringify({ _type: "playlist", entries: [] });
  process.env.RECHERCHE_SOUNDCLOUD = "0";
  await assert.rejects(() => rechercher("secours desactive", { secours: true }), /Sign in/);
  assert.ok(!lireAppels().some((a) => a.includes("scsearch")), lireAppels().join("\n"));
});

test("une erreur n'est pas gardée : la requête suivante réessaie", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  await assert.rejects(() => rechercher("reessai apres erreur"));
  delete process.env.FAKE_YT_ERREUR;
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  const resultats = await rechercher("reessai apres erreur");
  assert.equal(resultats.length, 4);
  assert.equal(lireAppels().length, 2);
});

test("meilleurResultat : écarte les directs, préfère une minute ou plus, sinon le premier", () => {
  const court = { title: "court", duration: 40 };
  const direct = { title: "direct", is_live: true, duration: 0 };
  const long = { title: "long", duration: 200 };
  const autre = { title: "autre", duration: 180 };
  assert.equal(meilleurResultat([direct, court, long, autre]).title, "long");
  assert.equal(meilleurResultat([direct, court]).title, "court");
  assert.equal(meilleurResultat([direct]), null);
  assert.equal(meilleurResultat([]), null);
});

test("nettoyerRequete : sans caractères de contrôle, longueur bornée", () => {
  assert.equal(nettoyerRequete("a\u0000b\n c"), "a b c");
  assert.equal(nettoyerRequete("x".repeat(150)).length, 100);
  assert.equal(nettoyerRequete(undefined), "");
});

test("versInformations : identifiant YouTube invalide écarté, adresse SoundCloud exigée", () => {
  assert.equal(versInformations({ id: "trop court" }, true), null);
  assert.equal(versInformations({ id: "abcdefghijk", title: "ok" }, true).webpage_url, "https://www.youtube.com/watch?v=abcdefghijk");
  assert.equal(versInformations({ url: "ftp://x" }, false), null);
});

test("creerChanson : musique créée sans appel à yt-dlp, membre demandeur conservé", () => {
  reinitialiser();
  const info = versInformations({ id: "MAKINA00001", title: "Makina Time", duration: 215, channel: "Artiste M" }, true);
  // DisTube ne garde le demandeur que s'il ressemble à un GuildMember (identifiants Discord, serveur).
  const membre = { id: "900000000000000002", user: { id: "900000000000000002" }, guild: { id: "900000000000000001" } };
  const chanson = extracteurYtDlp.creerChanson(info, { member: membre });
  assert.ok(chanson instanceof Song);
  assert.equal(chanson.url, "https://www.youtube.com/watch?v=MAKINA00001");
  assert.equal(chanson.duration, 215);
  assert.equal(chanson.member.id, "900000000000000002");
  assert.equal(chanson.plugin, extracteurYtDlp);
  assert.equal(lireAppels().length, 0);
});

test("lireLien : une seule vidéo, drapeau --no-playlist", async () => {
  reinitialiser();
  const info = await lireLien("https://www.youtube.com/watch?v=LIEN00000AA&list=PLabc");
  assert.equal(info.title, "Lien de test");
  assert.ok(lireAppels().some((a) => a.includes("--no-playlist")), lireAppels().join("\n"));
});

test("lireLien : un lien de playlist est refusé", async () => {
  reinitialiser();
  process.env.FAKE_LIEN_JSON = '{"_type":"playlist","entries":[{"id":"abcdefghijk"}]}';
  await assert.rejects(() => lireLien("https://www.youtube.com/playlist?list=PLabc"), /playlist/);
});

test("raisonIndisponible : cause lisible pour le salon, rien pour une erreur inconnue", () => {
  assert.match(raisonIndisponible(new Error("ERROR: [youtube:search] Sign in to confirm you're not a bot")), /pas un robot/);
  assert.match(raisonIndisponible(new Error("ERROR: HTTP Error 429: Too Many Requests")), /limite/);
  assert.match(raisonIndisponible(new Error("yt-dlp n'a pas répondu à temps")), /trop de temps/);
  assert.match(raisonIndisponible(new Error("spawn /data/yt-dlp ENOENT")), /introuvable/);
  assert.match(raisonIndisponible(new Error("Unable to connect to proxy: Tunnel connection failed")), /joindre/);
  assert.match(raisonIndisponible(new Error("ERROR: HTTP Error 403: Forbidden")), /refuse/);
  assert.equal(raisonIndisponible(new Error("quelque chose d'autre")), null);
});

test("YouTube et SoundCloud en erreur : c'est l'erreur de YouTube qui remonte", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  process.env.FAKE_SC_ERREUR = "1";
  await assert.rejects(() => rechercher("les deux en erreur", { secours: true }), /Sign in/);
  assert.ok(lireAppels().some((a) => a.endsWith("scsearch5:les deux en erreur")), lireAppels().join("\n"));
});

test("cookies YouTube : copie privée passée à yt-dlp, effacée après l'appel", async () => {
  reinitialiser();
  const cookies = path.join(os.tmpdir(), `tbm-test-cookies-${process.pid}.txt`);
  fs.writeFileSync(cookies, "# Netscape HTTP Cookie File\n");
  process.env.YTDLP_COOKIES = cookies;
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  try {
    await rechercher("avec cookies");
  } finally {
    delete process.env.YTDLP_COOKIES;
    fs.rmSync(cookies, { force: true });
  }
  const appel = lireAppels()[0];
  const copie = /--cookies (\S+)/.exec(appel)?.[1];
  assert.ok(copie, appel);
  assert.notEqual(copie, cookies);
  assert.ok(!fs.existsSync(copie), "la copie doit être effacée après l'appel");
});

test("YTDLP_COOKIES vers un fichier absent : yt-dlp est lancé sans cookies", async () => {
  reinitialiser();
  process.env.YTDLP_COOKIES = path.join(os.tmpdir(), `tbm-absent-${process.pid}.txt`);
  process.env.FAKE_YT_JSON = JSON.stringify(FIXTURE);
  try {
    assert.equal((await rechercher("cookies absents")).length, 4);
  } finally {
    delete process.env.YTDLP_COOKIES;
  }
  assert.ok(!lireAppels().some((a) => a.includes("--cookies")), lireAppels().join("\n"));
});

test("verifierRecherche : ne lève jamais d'erreur et teste les deux plateformes", async () => {
  reinitialiser();
  process.env.FAKE_YT_ERREUR = "1";
  process.env.FAKE_SC_ERREUR = "1";
  await verifierRecherche();
  const appels = lireAppels();
  assert.ok(appels.some((a) => a.endsWith("ytsearch1:musique")), appels.join("\n"));
  assert.ok(appels.some((a) => a.endsWith("scsearch1:musique")), appels.join("\n"));
});

(async () => {
  let reussis = 0;
  for (const { nom, fn } of tests) {
    try {
      await fn();
      reussis++;
      console.log(`  ok  ${nom}`);
    } catch (erreur) {
      console.log(`  KO  ${nom}\n      ${String(erreur.stack || erreur).split("\n").slice(0, 4).join("\n      ")}`);
    }
  }
  fs.rmSync(LOG, { force: true });
  console.log(`\n${reussis}/${tests.length} tests réussis`);
  process.exit(reussis === tests.length ? 0 : 1);
})();
