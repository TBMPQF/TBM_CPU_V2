"use strict";
// Tests de utils/distube.js. yt-dlp est remplacé par tests/fake-ytdlp/yt-dlp ; la sonde ffmpeg lit
// un flux WAV servi par un petit serveur HTTP local (port choisi par le système).
// Lancement : npm test (ou node tests/test-distube.js depuis la racine du dépôt).
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const FAKE_DIR = path.join(__dirname, "fake-ytdlp");
const LOG = path.join(os.tmpdir(), `tbm-distube-${process.pid}.log`);
process.env.YTDLP_DIR = FAKE_DIR;
process.env.FAKE_LOG = LOG;
fs.chmodSync(path.join(FAKE_DIR, "yt-dlp"), 0o755);

const RACINE = process.env.RACINE || path.join(__dirname, "..");
const { ExtracteurYtDlp, creerDisTube, argumentsYtDlp, OPTIONS_INFOS } = require(path.join(RACINE, "utils/distube.js"));
const { DisTube, DisTubeError, Song, Playlist } = require("distube");

const URL_VIDEO = "https://www.youtube.com/watch?v=abc123";
const plugin = new ExtracteurYtDlp();
let urlFlux = ""; // adresse du flux WAV local, fixée au démarrage des tests

// WAV de 2 secondes en silence (8 kHz, 16 bits, mono) : assez pour que ffmpeg ouvre le flux.
function construireWav(secondes) {
  const frequence = 8000;
  const donnees = Buffer.alloc(frequence * 2 * secondes);
  const entete = Buffer.alloc(44);
  entete.write("RIFF", 0);
  entete.writeUInt32LE(36 + donnees.length, 4);
  entete.write("WAVE", 8);
  entete.write("fmt ", 12);
  entete.writeUInt32LE(16, 16); // taille du bloc fmt
  entete.writeUInt16LE(1, 20); // PCM
  entete.writeUInt16LE(1, 22); // mono
  entete.writeUInt32LE(frequence, 24);
  entete.writeUInt32LE(frequence * 2, 28); // octets par seconde
  entete.writeUInt16LE(2, 32); // octets par échantillon
  entete.writeUInt16LE(16, 34); // bits par échantillon
  entete.write("data", 36);
  entete.writeUInt32LE(donnees.length, 40);
  return Buffer.concat([entete, donnees]);
}

async function demarrerServeurFlux() {
  const wav = construireWav(2);
  const serveur = http.createServer((requete, reponse) => {
    if (requete.url !== "/test.wav") return reponse.writeHead(404).end();
    reponse.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
    reponse.end(wav);
  });
  await new Promise((resolve) => serveur.listen(0, "127.0.0.1", resolve));
  return { serveur, url: `http://127.0.0.1:${serveur.address().port}/test.wav` };
}

const tests = [];
const test = (nom, fn) => tests.push({ nom, fn });

const lireAppels = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8") : "");
const viderAppels = () => fs.rmSync(LOG, { force: true });

test("validate : seules les adresses web sont confiées à yt-dlp", () => {
  assert.equal(plugin.validate("https://youtu.be/abc123"), true);
  assert.equal(plugin.validate("http://example.com/x"), true);
  assert.equal(plugin.validate("Shape of you"), false);
  assert.equal(plugin.validate(undefined), false);
});

test("resolve : titre, durée et lien lus sur stdout, même avec du bruit sur stderr", async () => {
  process.env.FAKE_BRUIT = "1";
  try {
    const song = await plugin.resolve(URL_VIDEO, {});
    assert.ok(song instanceof Song);
    assert.equal(song.name, "Titre — de test 🎵");
    assert.equal(song.duration, 215);
    assert.equal(song.url, URL_VIDEO);
    assert.equal(song.source, "youtube");
    assert.equal(song.plugin, plugin);
  } finally {
    delete process.env.FAKE_BRUIT;
  }
});

test("appel yt-dlp : jamais --no-call-home, Node activé, URL en dernier", async () => {
  viderAppels();
  await plugin.resolve(URL_VIDEO, {});
  const appel = lireAppels();
  assert.ok(!appel.includes("--no-call-home"), appel);
  assert.ok(appel.includes("--js-runtimes node"), appel);
  for (const drapeau of ["--dump-single-json", "--skip-download", "--simulate", "--prefer-free-formats"]) {
    assert.ok(appel.includes(drapeau), `${drapeau} absent : ${appel}`);
  }
  assert.ok(!appel.includes("--no-warnings"), "les avertissements de yt-dlp doivent rester visibles");
  assert.ok(appel.trim().endsWith(URL_VIDEO), appel);
});

test("getStreamURL : format ba/ba* et lien du flux audio", async () => {
  viderAppels();
  process.env.FAKE_URL_FLUX = urlFlux; // flux local joignable : la sonde ffmpeg doit l'ouvrir
  let url;
  try {
    url = await plugin.getStreamURL({ url: URL_VIDEO });
  } finally {
    delete process.env.FAKE_URL_FLUX;
  }
  assert.equal(url, urlFlux);
  const appel = lireAppels();
  assert.ok(appel.includes("--format ba/ba*"), appel);
  assert.ok(!appel.includes("--no-call-home"), appel);
});

test("erreur yt-dlp : DisTubeError YTDLP_ERROR avec le message de yt-dlp", async () => {
  process.env.FAKE_ERREUR = "1";
  try {
    await plugin.resolve(URL_VIDEO, {});
    assert.fail("une erreur était attendue");
  } catch (erreur) {
    assert.ok(erreur instanceof DisTubeError, String(erreur));
    assert.equal(erreur.errorCode, "YTDLP_ERROR");
    assert.ok(erreur.message.includes("Video unavailable"), erreur.message);
  } finally {
    delete process.env.FAKE_ERREUR;
  }
});

test("playlist : les entrées vides sont ignorées", async () => {
  process.env.FAKE_PLAYLIST = "1";
  try {
    const liste = await plugin.resolve("https://www.youtube.com/playlist?list=PL1", {});
    assert.ok(liste instanceof Playlist);
    assert.equal(liste.name, "Ma liste");
    assert.equal(liste.songs.length, 1);
  } finally {
    delete process.env.FAKE_PLAYLIST;
  }
});

test("argumentsYtDlp : conversion des options en drapeaux", () => {
  assert.deepEqual(
    argumentsYtDlp({ dumpSingleJson: true, format: "ba/ba*", skipDownload: false, jsRuntimes: "node", vide: null }),
    ["--dump-single-json", "--format", "ba/ba*", "--js-runtimes", "node"]
  );
  assert.ok(!("noCallHome" in OPTIONS_INFOS), "noCallHome ne doit plus être passé");
});

test("creerDisTube : une instance, le plugin yt-dlp et les options ffmpeg de reconnexion", () => {
  // discord.js doit être la même copie que celle de DisTube (sinon « instanceof » échoue)
  const { Client } = require(require.resolve("discord.js", { paths: [path.dirname(require.resolve("distube"))] }));
  // sans connexion : DisTube exige l'intent GuildVoiceStates, comme le vrai bot
  const bot = new Client({ intents: ["Guilds", "GuildVoiceStates"] });
  try {
    const distube = creerDisTube(bot);
    assert.ok(distube instanceof DisTube);
    assert.equal(distube.plugins.filter((p) => p instanceof ExtracteurYtDlp).length, 1);
    assert.equal(distube.options.ffmpeg.args.input.reconnect_on_network_error, 1);
    assert.equal(distube.options.ffmpeg.args.global.loglevel, "error");
  } finally {
    bot.destroy();
  }
});

(async () => {
  const { serveur, url } = await demarrerServeurFlux();
  urlFlux = url;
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
  await new Promise((resolve) => serveur.close(resolve));
  fs.rmSync(LOG, { force: true });
  console.log(`\n${reussis}/${tests.length} tests réussis`);
  if (reussis !== tests.length) process.exitCode = 1;
})();
