"use strict";
// Tests du cache des images distantes (utils/imagesDistantes.js) : coalescence des demandes simultanées, échecs
// non gardés, durée de vie des avatars, capacité bornée et ordre d'utilisation. Lancement :
// node tests/test-images-distantes.js (depuis la racine du dépôt). Aucun réseau : le chargeur et l'horloge sont
// factices.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const {
  chargerImageDistante, viderCacheImages, CAPACITE_MAX, DUREE_AVATAR_MS,
} = require(path.join(RACINE, "utils", "imagesDistantes.js"));

// Chargeur factice : compte les téléchargements par URL, et renvoie un objet « image » propre à l'URL.
// `echecs` liste les URL qui échouent à leur prochain appel (une seule fois chacune).
function chargeurFactice({ echecs = [] } = {}) {
  const compte = new Map();
  const aEchouer = new Set(echecs);
  const chargeur = async (url) => {
    compte.set(url, (compte.get(url) ?? 0) + 1);
    await new Promise((resolve) => setImmediate(resolve));
    if (aEchouer.has(url)) {
      aEchouer.delete(url);
      throw new Error(`échec réseau pour ${url}`);
    }
    return { url };
  };
  return { chargeur, compte: (url) => compte.get(url) ?? 0 };
}

// Horloge factice, réglée à la main.
function horlogeFactice(depart = 0) {
  let instant = depart;
  return { maintenant: () => instant, avancer: (ms) => { instant += ms; } };
}

let echecs = 0;
async function test(nom, fonction) {
  viderCacheImages();
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stdout.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  await test("même URL demandée en parallèle : un seul téléchargement", async () => {
    const { chargeur, compte } = chargeurFactice();
    const [a, b, c] = await Promise.all([
      chargerImageDistante("https://img.test/a.png", { chargeur }),
      chargerImageDistante("https://img.test/a.png", { chargeur }),
      chargerImageDistante("https://img.test/a.png", { chargeur }),
    ]);
    assert.strictEqual(compte("https://img.test/a.png"), 1);
    assert.strictEqual(a, b);
    assert.strictEqual(b, c);
  });

  await test("image déjà chargée : réutilisée sans nouveau téléchargement", async () => {
    const { chargeur, compte } = chargeurFactice();
    const premiere = await chargerImageDistante("https://img.test/b.png", { chargeur });
    const seconde = await chargerImageDistante("https://img.test/b.png", { chargeur });
    assert.strictEqual(compte("https://img.test/b.png"), 1);
    assert.strictEqual(premiere, seconde);
  });

  await test("échec : rien n'est gardé, la demande suivante réessaie", async () => {
    const url = "https://img.test/c.png";
    const { chargeur, compte } = chargeurFactice({ echecs: [url] });
    await assert.rejects(chargerImageDistante(url, { chargeur }), /échec réseau/);
    const image = await chargerImageDistante(url, { chargeur });
    assert.strictEqual(compte(url), 2);
    assert.strictEqual(image.url, url);
  });

  await test("erreur levée de façon synchrone par le chargeur : rejet ordinaire", async () => {
    const chargeurDefectueux = () => { throw new Error("chargeur cassé"); };
    await assert.rejects(
      chargerImageDistante("https://img.test/d.png", { chargeur: chargeurDefectueux }),
      /chargeur cassé/
    );
  });

  await test("avatar : rechargé une fois sa durée de vie écoulée", async () => {
    const { chargeur, compte } = chargeurFactice();
    const horloge = horlogeFactice(1000);
    const url = "https://img.test/avatar.png";
    await chargerImageDistante(url, { chargeur, horloge: horloge.maintenant, dureeMs: DUREE_AVATAR_MS });
    horloge.avancer(DUREE_AVATAR_MS - 1);
    await chargerImageDistante(url, { chargeur, horloge: horloge.maintenant, dureeMs: DUREE_AVATAR_MS });
    assert.strictEqual(compte(url), 1, "encore valable juste avant l'échéance");
    horloge.avancer(1);
    await chargerImageDistante(url, { chargeur, horloge: horloge.maintenant, dureeMs: DUREE_AVATAR_MS });
    assert.strictEqual(compte(url), 2, "rechargé à l'échéance");
  });

  await test("image sans durée de vie : jamais rechargée à cause du temps", async () => {
    const { chargeur, compte } = chargeurFactice();
    const horloge = horlogeFactice();
    const url = "https://img.test/icone.png";
    await chargerImageDistante(url, { chargeur, horloge: horloge.maintenant });
    horloge.avancer(10 * DUREE_AVATAR_MS);
    await chargerImageDistante(url, { chargeur, horloge: horloge.maintenant });
    assert.strictEqual(compte(url), 1);
  });

  await test("capacité bornée : la plus ancienne entrée part la première", async () => {
    const { chargeur, compte } = chargeurFactice();
    for (let i = 0; i <= CAPACITE_MAX; i++) {
      await chargerImageDistante(`https://img.test/x${i}.png`, { chargeur });
    }
    assert.strictEqual(compte("https://img.test/x0.png"), 1);
    await chargerImageDistante("https://img.test/x0.png", { chargeur });
    assert.strictEqual(compte("https://img.test/x0.png"), 2, "x0 a été retirée du cache");
    assert.strictEqual(compte(`https://img.test/x${CAPACITE_MAX}.png`), 1);
  });

  await test("entrée consultée récemment : elle n'est pas retirée avant les autres", async () => {
    const { chargeur, compte } = chargeurFactice();
    for (let i = 0; i < CAPACITE_MAX; i++) {
      await chargerImageDistante(`https://img.test/y${i}.png`, { chargeur });
    }
    await chargerImageDistante("https://img.test/y0.png", { chargeur }); // consultée à nouveau : fin de file
    await chargerImageDistante("https://img.test/nouvelle.png", { chargeur }); // le cache est plein : y1 part
    await chargerImageDistante("https://img.test/y0.png", { chargeur });
    assert.strictEqual(compte("https://img.test/y0.png"), 1, "y0 est restée en cache");
    await chargerImageDistante("https://img.test/y1.png", { chargeur });
    assert.strictEqual(compte("https://img.test/y1.png"), 2, "y1, la plus ancienne, a été retirée");
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du cache d'images passent\n");
  }
})();
