"use strict";
// Tests des statistiques Apex Legends (interactions/apexStats.js) : routage du bouton et de la modale,
// enregistrement du pseudo, carte de rang et message d'erreur. Aucune base ni réseau : le modèle, fetch
// et config.json (généré au démarrage du conteneur) sont remplacés par des faux avant le chargement.
// Lancement : node tests/test-apex.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const Module = require("module");

const RACINE = path.join(__dirname, "..");

// Remplace un module du projet ou une dépendance par un faux, avant qu'un autre module ne le charge.
function remplacer(fichier, faux) {
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}

// Ce que le module demande au faux modèle et au faux fetch est journalisé dans « appels ».
const appels = [];

// Faux modèle ApexStats : le profil renvoyé par findOne, et le profil renvoyé après enregistrement.
const fauxModele = {
  profil: null,
  profilEnregistre: null,
  findOne: async (filtre) => {
    appels.push(["findOne", filtre]);
    return fauxModele.profil;
  },
  findOneAndUpdate: async (filtre, maj) => {
    appels.push(["findOneAndUpdate", filtre, maj]);
    return fauxModele.profilEnregistre;
  },
};

// Faux fetch : la réponse de l'API Apex (corps JSON), ou une erreur.
let reponseApi = null;
globalThis.fetch = async (url, options) => {
  appels.push(["fetch", url, options]);
  if (reponseApi instanceof Error) throw reponseApi;
  return { ok: true, status: 200, json: async () => reponseApi.data };
};

remplacer(require.resolve(path.join(RACINE, "models/apexStats.js")), fauxModele);

// config.json n'existe pas ici : seule la clé de l'API est fournie, et uniquement au module testé.
const chargementOrigine = Module._load;
Module._load = function (requete, parent) {
  if (requete === "../config" && parent && parent.filename === path.join(RACINE, "interactions", "apexStats.js")) {
    return { apex_api: "test" };
  }
  return chargementOrigine.apply(this, arguments);
};
const { gererApexStats } = require(path.join(RACINE, "interactions", "apexStats.js"));
Module._load = chargementOrigine;

// Faux bouton ou faux envoi de modale, avec les champs saisis et la liste de ce qui lui a été envoyé.
function fauxInteraction({ bouton = false, modale = false, customId, champs = {} }) {
  const envois = [];
  const interaction = {
    customId,
    user: { id: "111", username: "membre", displayAvatarURL: () => "" },
    guild: { name: "Serveur de test" },
    deferred: false,
    replied: false,
    isButton: () => bouton,
    isModalSubmit: () => modale,
    fields: { getTextInputValue: (id) => champs[id] ?? "" },
    showModal: async (modal) => { envois.push(["showModal", modal]); },
    reply: async (options) => { envois.push(["reply", options]); },
    deferReply: async (options) => { envois.push(["deferReply", options]); interaction.deferred = true; },
    editReply: async (options) => { envois.push(["editReply", options]); },
    envois,
  };
  return interaction;
}

function fauxProfil(surcharges = {}) {
  return {
    gameUsername: "pseudo",
    platform: "PC",
    dailyRpGained: 0,
    weeklyRpGained: 0,
    lastRankScore: undefined,
    save: async () => {},
    ...surcharges,
  };
}

// Réponse de l'API sans rang connu : la carte se dessine sans télécharger d'image.
const REPONSE_NON_CLASSE = {
  data: { global: { rank: { rankName: "Unranked", rankScore: 0 } }, legends: { selected: { LegendName: "Bloodhound" } } },
};

let echecs = 0;
async function test(nom, fonction) {
  appels.length = 0;
  try {
    await fonction();
    console.log(`  ok  ${nom}`);
  } catch (erreur) {
    echecs++;
    console.error(`  KO  ${nom}\n      ${erreur.message}`);
  }
}

(async () => {
  await test("une autre interaction n'est pas traitée ici", async () => {
    const bouton = fauxInteraction({ bouton: true, customId: "AUTRE_BOUTON" });
    const modale = fauxInteraction({ modale: true, customId: "AUTRE_MODALE" });
    assert.strictEqual(await gererApexStats(bouton), false);
    assert.strictEqual(await gererApexStats(modale), false);
    assert.strictEqual(bouton.envois.length + modale.envois.length, 0);
    assert.strictEqual(appels.length, 0);
  });

  await test("bouton sans profil : ouvre la modale d'enregistrement", async () => {
    fauxModele.profil = null;
    const interaction = fauxInteraction({ bouton: true, customId: "STATS_APEX_BUTTON" });
    assert.strictEqual(await gererApexStats(interaction), true);
    assert.deepStrictEqual(interaction.envois.map((e) => e[0]), ["showModal"]);
    assert.strictEqual(interaction.envois[0][1].toJSON().custom_id, "APEX_REGISTER_MODAL");
    assert.deepStrictEqual(appels, [["findOne", { discordId: "111" }]]);
  });

  await test("bouton avec profil : affiche la carte de rang", async () => {
    fauxModele.profil = fauxProfil();
    reponseApi = REPONSE_NON_CLASSE;
    const interaction = fauxInteraction({ bouton: true, customId: "STATS_APEX_BUTTON" });
    assert.strictEqual(await gererApexStats(interaction), true);
    assert.deepStrictEqual(interaction.envois.map((e) => e[0]), ["deferReply", "editReply"]);
    const image = interaction.envois[1][1].files[0];
    assert.strictEqual(image.name, "apex-rank.png");
    assert.ok(Buffer.isBuffer(image.attachment));
    const requeteApi = appels.find((a) => a[0] === "fetch");
    const adresse = new URL(requeteApi[1]);
    assert.strictEqual(`${adresse.origin}${adresse.pathname}`, "https://api.mozambiquehe.re/bridge");
    assert.deepStrictEqual(Object.fromEntries(adresse.searchParams), { auth: "test", player: "pseudo", platform: "PC" });
  });

  await test("bouton avec profil : erreur de l'API, message d'erreur", async () => {
    fauxModele.profil = fauxProfil();
    reponseApi = new Error("délai dépassé");
    const interaction = fauxInteraction({ bouton: true, customId: "STATS_APEX_BUTTON" });
    const ancienErreur = console.error;
    console.error = () => {};
    try {
      assert.strictEqual(await gererApexStats(interaction), true);
    } finally {
      console.error = ancienErreur;
    }
    const dernier = interaction.envois[interaction.envois.length - 1];
    assert.strictEqual(dernier[0], "editReply");
    assert.match(dernier[1].content, /Erreur lors de la récupération/);
  });

  await test("modale à plateforme invalide : réponse éphémère, rien d'enregistré", async () => {
    const interaction = fauxInteraction({
      modale: true,
      customId: "APEX_REGISTER_MODAL",
      champs: { platform: "Atari", gameUsername: "pseudo" },
    });
    assert.strictEqual(await gererApexStats(interaction), true);
    assert.deepStrictEqual(interaction.envois.map((e) => e[0]), ["reply"]);
    assert.match(interaction.envois[0][1].content, /Plateforme invalide/);
    assert.strictEqual(appels.some((a) => a[0] === "findOneAndUpdate"), false);
  });

  await test("modale valide : enregistre la plateforme normalisée, puis affiche la carte", async () => {
    fauxModele.profilEnregistre = fauxProfil({ platform: "PS4" });
    reponseApi = REPONSE_NON_CLASSE;
    const interaction = fauxInteraction({
      modale: true,
      customId: "APEX_REGISTER_MODAL",
      champs: { platform: "ps", gameUsername: "pseudo" },
    });
    assert.strictEqual(await gererApexStats(interaction), true);
    const enregistrement = appels.find((a) => a[0] === "findOneAndUpdate");
    assert.deepStrictEqual(enregistrement[1], { discordId: "111" });
    assert.strictEqual(enregistrement[2].$set.platform, "PS4");
    assert.strictEqual(enregistrement[2].$set.gameUsername, "pseudo");
    assert.deepStrictEqual(interaction.envois.map((e) => e[0]), ["deferReply", "editReply"]);
  });

  if (echecs > 0) {
    console.error(`\n${echecs} test(s) en échec.`);
    process.exit(1);
  }
  console.log("\nTous les tests Apex sont passés.");
})();
