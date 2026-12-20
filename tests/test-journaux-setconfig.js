"use strict";
// Tests des journaux réglables dans /setconfig (catégorie Log) : registre, coupure d'un journal, écran Log et son gestionnaire.
// Lancement : node tests/test-journaux-setconfig.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { ButtonStyle } = require("discord.js");

const RACINE = path.join(__dirname, "..");

// config.json est généré au démarrage du conteneur : une requête vers config reçoit le faux avant tout chargement.
const CONFIG = path.join(RACINE, "config.json");
const CONFIG_SANS_EXTENSION = path.join(RACINE, "config");
const resolutionOriginale = Module._resolveFilename;
Module._resolveFilename = function (requete, parent, ...reste) {
  if (parent?.filename && path.resolve(path.dirname(parent.filename), requete) === CONFIG_SANS_EXTENSION) return CONFIG;
  return resolutionOriginale.call(this, requete, parent, ...reste);
};
require.cache[CONFIG] = {
  id: CONFIG, filename: CONFIG, loaded: true, exports: { mongourl: "mongodb://test" },
  children: [], paths: [],
};
require("mongoose").connect = async () => {};

const journal = require(path.join(RACINE, "utils", "journal.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const { journaliserAchat } = require(path.join(RACINE, "utils", "journalBoutique.js"));
const { construireComposantsLog } = require(path.join(RACINE, "utils", "menuSetconfig.js"));
const { enregistrerJournaux, activerTousLesJournaux, couperTousLesJournaux } = require(path.join(RACINE, "interactions", "setconfigEcrans.js"));
const { construireEcranLog } = require(path.join(RACINE, "utils", "logEcran.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON_LOGS = "100000000000000003";

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// Un salon des logs : les envois sont notés.
function salonFactice() {
  const salon = {
    envois: [],
    send: async (envoi) => {
      salon.envois.push(envoi);
      return envoi;
    },
  };
  return salon;
}

function serveurFactice(salon) {
  return { id: ID_SERVEUR, channels: { cache: new Map([[ID_SALON_LOGS, salon]]) } };
}

// Les valeurs des options cochées (journaux actifs) d'un menu.
function optionsCochees(menu) {
  return menu.options.filter((option) => option.data.default).map((option) => option.data.value);
}

// Les trois menus des journaux d'un écran : la première case de leur rangée a un identifiant qui commence par LOG_JOURNAUX.
function menusDesJournaux(composants) {
  return composants
    .filter((rangee) => rangee.components[0]?.data?.custom_id?.startsWith(journal.ID_MENU_JOURNAUX))
    .map((rangee) => rangee.components[0]);
}

// Les journaux actifs d'un écran : les cases cochées des trois menus, réunies.
function cochesDesMenus(composants) {
  return menusDesJournaux(composants).flatMap(optionsCochees);
}

// Le menu d'un thème, par son identifiant.
function menuDuTheme(id) {
  return journal.MENUS_JOURNAUX.find((theme) => theme.id === id);
}

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

test("registre : clés uniques, libellés et descriptions qui tiennent dans Discord, 25 journaux au plus", () => {
  const cles = journal.JOURNAUX.map((item) => item.cle);
  assert.strictEqual(new Set(cles).size, cles.length);
  assert.ok(cles.length <= 25, `${cles.length} journaux`);
  for (const item of journal.JOURNAUX) {
    assert.ok(item.libelle.length > 0 && item.libelle.length <= 100, `libellé de ${item.cle}`);
    assert.ok(item.description.length > 0 && item.description.length <= 100, `description de ${item.cle}`);
    assert.ok(item.emoji, `emoji de ${item.cle}`);
  }
});

test("registre : sanctions, boutique, automod, erreurs et connexion font partie des journaux réglables", () => {
  for (const cle of ["sanctions", "boutique", "automod", "erreurs", "connexion"]) {
    assert.ok(journal.CLES_JOURNAUX.includes(cle), cle);
  }
});

test("journalActif : sans configuration ou sans coupure, tous les journaux restent actifs", () => {
  assert.strictEqual(journal.journalActif(undefined, "departs"), true);
  assert.strictEqual(journal.journalActif({}, "departs"), true);
  assert.strictEqual(journal.journalActif({ journauxDesactives: [] }, "departs"), true);
});

test("journalActif : seul le journal coupé devient inactif", () => {
  const configuration = { journauxDesactives: ["departs"] };
  assert.strictEqual(journal.journalActif(configuration, "departs"), false);
  assert.strictEqual(journal.journalActif(configuration, "sanctions"), true);
});

test("envoyerJournal : un journal coupé n'envoie rien, un journal actif envoie", async () => {
  const salon = salonFactice();
  const configuration = { logChannelID: ID_SALON_LOGS, journauxDesactives: ["sanctions"] };
  await avecFaux([[ServerConfig, "findOne", async () => configuration]], async () => {
    assert.strictEqual(await journal.envoyerJournal(serveurFactice(salon), { titre: "coupé" }, "sanctions"), false);
    assert.strictEqual(await journal.envoyerJournal(serveurFactice(salon), { titre: "actif" }, "departs"), true);
  });
  assert.strictEqual(salon.envois.length, 1);
  assert.deepStrictEqual(salon.envois[0], { embeds: [{ titre: "actif" }] });
});

test("journaliserAchat : un journal boutique coupé ne publie rien", async () => {
  const salon = salonFactice();
  const configuration = { logChannelID: ID_SALON_LOGS, journauxDesactives: ["boutique"] };
  const resultat = await avecFaux([[ServerConfig, "findOne", async () => configuration]], () =>
    journaliserAchat({ guild: serveurFactice(salon), membre: {}, article: {}, profil: {}, soldeAvant: 0, bilan: {} })
  );
  assert.strictEqual(resultat, false);
  assert.strictEqual(salon.envois.length, 0);
});

test("menus des journaux : trois menus, un par thème, et chaque journal dans un seul menu", () => {
  const composants = construireComposantsLog(true, []);
  assert.strictEqual(composants.length, 5, "cinq rangées au plus : boutons, trois menus des journaux, menu de base");
  const menus = menusDesJournaux(composants);
  assert.deepStrictEqual(menus.map((menu) => menu.data.custom_id), journal.MENUS_JOURNAUX.map((theme) => theme.id));
  const cles = menus.flatMap((menu) => menu.options.map((option) => option.data.value));
  assert.strictEqual(new Set(cles).size, cles.length, "un journal dans un seul menu");
  assert.deepStrictEqual(cles.slice().sort(), journal.CLES_JOURNAUX.slice().sort());
});

test("menus des journaux : chaque menu tient dans les limites de Discord (25 options au plus, choix de 0 à toutes les options)", () => {
  for (const menu of menusDesJournaux(construireComposantsLog(true, []))) {
    assert.ok(menu.options.length >= 1 && menu.options.length <= 25, `${menu.data.custom_id} : ${menu.options.length} options`);
    assert.strictEqual(menu.data.min_values, 0, menu.data.custom_id);
    assert.strictEqual(menu.data.max_values, menu.options.length, menu.data.custom_id);
    assert.ok(menu.data.placeholder.length <= 150, `placeholder de ${menu.data.custom_id}`);
  }
});

test("menus des journaux : une case n'est cochée que si son journal est actif", () => {
  const composants = construireComposantsLog(true, ["departs", "boutique"]);
  assert.deepStrictEqual(
    cochesDesMenus(composants).sort(),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "departs" && cle !== "boutique").sort()
  );
});

test("écran Log : sans salon des logs, « Ajouter » est vert et « Réinitialiser » est grisé", () => {
  const [rangeeBoutons] = construireComposantsLog(false, []);
  const [boutonAjout, boutonReinitialiser] = rangeeBoutons.components;
  assert.strictEqual(boutonAjout.data.label, "𝐀jouter 𝐒alon");
  assert.strictEqual(boutonAjout.data.style, ButtonStyle.Success);
  assert.strictEqual(boutonReinitialiser.data.disabled, true);
});

test("/setconfig, Log : décocher un journal le coupe et met le compteur à jour", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    customId: "LOG_JOURNAUX_COMMUNAUTE",
    guild: { id: ID_SERVEUR },
    values: menuDuTheme("LOG_JOURNAUX_COMMUNAUTE").cles.filter((cle) => cle !== "departs"),
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS })],
  ], () => enregistrerJournaux(interaction));

  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: ["departs"] } }]);
  assert.ok(
    reponse.embeds[0].data.description.includes(`\`${journal.JOURNAUX.length - 1} sur ${journal.JOURNAUX.length}\``),
    "le compteur de journaux actifs suit la modification"
  );
  assert.deepStrictEqual(
    cochesDesMenus(reponse.components).sort(),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "departs").sort()
  );
});

test("/setconfig, Log : un menu vidé coupe son thème, sans toucher aux journaux coupés des autres thèmes", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    customId: "LOG_JOURNAUX_MODERATION",
    guild: { id: ID_SERVEUR },
    values: [],
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS, logChannelName: "logs", journauxDesactives: ["boutique"] })],
  ], () => enregistrerJournaux(interaction));

  const moderation = menuDuTheme("LOG_JOURNAUX_MODERATION").cles;
  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: ["boutique", ...moderation] } }]);
  assert.deepStrictEqual(
    cochesDesMenus(reponse.components).sort(),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "boutique" && !moderation.includes(cle)).sort()
  );
});

test("/setconfig, Log : chaque thème affiche son nombre de journaux actifs", async () => {
  let reponse = null;
  const interaction = {
    customId: "LOG_JOURNAUX_ECONOMIE",
    guild: { id: ID_SERVEUR },
    values: menuDuTheme("LOG_JOURNAUX_ECONOMIE").cles.filter((cle) => cle !== "daily" && cle !== "boutique"),
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async () => ({})],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS, logChannelName: "logs" })],
  ], () => enregistrerJournaux(interaction));

  const description = reponse.embeds[0].data.description;
  assert.ok(description.includes("**𝐌odération** : `10 sur 10`"), description);
  assert.ok(description.includes("**𝐄conomie** : `3 sur 5`"), description);
  assert.ok(description.includes("**𝐂ommunauté & bot** : `5 sur 5`"), description);
});

test("/setconfig, Log : l'ancien menu unique (anciens messages) couvre les vingt journaux", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    customId: "LOG_JOURNAUX",
    guild: { id: ID_SERVEUR },
    values: journal.CLES_JOURNAUX.filter((cle) => cle !== "departs"),
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS, logChannelName: "logs", journauxDesactives: ["boutique"] })],
  ], () => enregistrerJournaux(interaction));

  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: ["departs"] } }]);
  assert.deepStrictEqual(
    cochesDesMenus(reponse.components).sort(),
    journal.CLES_JOURNAUX.filter((cle) => cle !== "departs").sort()
  );
});

test("écran Log : le compteur indique les journaux actifs sur le total, et le salon", () => {
  const ecran = construireEcranLog({ logChannelID: ID_SALON_LOGS, logChannelName: "logs", journauxDesactives: ["departs", "boutique"] });
  const description = ecran.embeds[0].data.description;
  assert.ok(description.includes(`\`${journal.JOURNAUX.length - 2} sur ${journal.JOURNAUX.length}\``), description);
  assert.ok(description.includes("`logs`"), description);
});

test("écran Log : aucune ligne de la description ne commence par des espaces, sinon Discord imbrique les puces", () => {
  const ecran = construireEcranLog({ logChannelID: ID_SALON_LOGS, logChannelName: "logs", journauxDesactives: [] });
  for (const ligne of ecran.embeds[0].data.description.split("\n")) {
    assert.ok(!/^\s/.test(ligne), `ligne indentée : « ${ligne} »`);
  }
});

test("écran Log : « Tout activer » et « Tout couper » s'ajoutent à la première rangée", () => {
  const [rangeeBoutons] = construireComposantsLog(true, []);
  assert.deepStrictEqual(
    rangeeBoutons.components.map((bouton) => bouton.data.custom_id),
    ["LOG_BUTTON", "LOG_DESAC", "LOG_TOUT_ACTIVER", "LOG_TOUT_COUPER"]
  );
});

test("/setconfig, Log : « Tout activer » vide la liste des journaux coupés et redessine l'écran", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    guild: { id: ID_SERVEUR },
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS, logChannelName: "logs" })],
  ], () => activerTousLesJournaux(interaction));

  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: [] } }]);
  assert.ok(reponse.embeds[0].data.description.includes(`\`${journal.JOURNAUX.length} sur ${journal.JOURNAUX.length}\``));
  assert.strictEqual(cochesDesMenus(reponse.components).length, journal.JOURNAUX.length);
});

test("/setconfig, Log : « Tout couper » coupe tous les journaux", async () => {
  const appels = [];
  let reponse = null;
  const interaction = {
    guild: { id: ID_SERVEUR },
    update: async (contenu) => {
      reponse = contenu;
    },
  };
  await avecFaux([
    [ServerConfig, "findOneAndUpdate", async (filtre, maj) => {
      appels.push({ filtre, maj });
      return {};
    }],
    [ServerConfig, "findOne", async () => ({ logChannelID: ID_SALON_LOGS, logChannelName: "logs" })],
  ], () => couperTousLesJournaux(interaction));

  assert.deepStrictEqual(appels, [{ filtre: { serverID: ID_SERVEUR }, maj: { journauxDesactives: journal.CLES_JOURNAUX.slice() } }]);
  assert.ok(reponse.embeds[0].data.description.includes(`\`0 sur ${journal.JOURNAUX.length}\``));
  assert.deepStrictEqual(cochesDesMenus(reponse.components), []);
});

test("menu des journaux : chaque libellé tient dans une case (25 caractères au plus, Discord coupe le reste)", () => {
  for (const item of journal.JOURNAUX) {
    assert.ok(item.libelle.length <= 25, `${item.libelle} : ${item.libelle.length} caractères`);
  }
});

test("indentation : aucune ligne de texte des écrans ne commence par des espaces", () => {
  const fichiers = ["Events/interactionsetconfig.js", "utils/logEcran.js", "interactions/daily.js", "utils/saviezVous.js"];
  for (const fichier of fichiers) {
    fs.readFileSync(path.join(RACINE, fichier), "utf8").split("\n").forEach((ligne, index) => {
      assert.ok(!/^[ \t]+(?:- \*\*|[^\x00-\x7F])/.test(ligne), `${fichier}, ligne ${index + 1} : « ${ligne.trim()} »`);
    });
  }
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
