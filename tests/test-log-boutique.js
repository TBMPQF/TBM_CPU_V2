"use strict";
// Tests du fil « boutique » : chaque achat réussi est signalé dans le salon des logs, avec les statistiques du membre
// au moment de la transaction. Un achat refusé ou annulé n'est pas journalisé, et une panne du journal ne touche pas l'achat.
// Lancement : node tests/test-log-boutique.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les modèles, le salon et les fils sont des faux.
const assert = require("assert");
const path = require("path");
const Module = require("module");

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

const journalBoutique = require(path.join(RACINE, "utils", "journalBoutique.js"));
const boutique = require(path.join(RACINE, "utils", "boutique.js"));
const { libelleType } = require(path.join(RACINE, "utils", "boutiqueCatalogue.js"));
const Boutique = require(path.join(RACINE, "models", "boutique.js"));
const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const User = require(path.join(RACINE, "models", "experience.js"));

const SERVEUR = "100000000000000001";
const SALON_LOGS = "100000000000000010";
const MEMBRE_ID = "100000000000000002";
const BILAN = "Rôle **Pilote** débloqué à vie !";
const PILOTE = {
  articleID: "pilote", nom: "Rôle Pilote", emoji: "🎖️", type: "role_permanent",
  prix: 150, roleID: "900", actif: true, valeur: 1, dureeHeures: 0,
};
// Profil juste après le débit d'un achat de 150 Falconix : 200 avant, 50 après.
const PROFIL = {
  serverID: SERVEUR, userID: MEMBRE_ID, falconix: 50, level: 12, prestige: 1, xp: 3450, careerXP: 12300,
  messageCount: 1204, voiceTime: 11520, consecutiveDaily: 5, maxDaily: 9, jetonsRattrapage: 2,
};

const nombre = (n) => n.toLocaleString("fr-FR");

// Ce que les faux fils et le faux salon ont reçu, dans l'ordre. Les tests le réinitialisent avant chaque cas.
const actions = [];
const erreursConsole = [];
const filtresClassement = [];
const envois = () => actions.filter((a) => a.type === "envoi");

const attendre = () => new Promise((resolve) => setTimeout(resolve, 5)); // les faux répondent tout de suite : le journal est fini à ce moment

// Fil fictif : son nom, son état d'archivage, et l'envoi qu'il refuse si on le lui demande.
function faitFil({ id, name = "boutique", archive = false, envoiRefuse = null }) {
  return {
    id,
    name,
    archived: archive,
    async setArchived(valeur) {
      actions.push({ type: "desarchivage", fil: id, valeur });
      this.archived = valeur;
      return this;
    },
    async send(contenu) {
      if (envoiRefuse) throw envoiRefuse;
      actions.push({ type: "envoi", fil: id, embed: contenu.embeds[0] });
      return {};
    },
  };
}

// Salon des logs : fils actifs et archivés. Une création ajoute le fil à la liste active, comme Discord.
function faitSalon({ actifs = [], archives = [], creation = null } = {}) {
  const salon = {
    id: SALON_LOGS,
    creations: [],
    threads: {
      async fetchActive() { return { threads: new Map(actifs.map((f) => [f.id, f])) }; },
      async fetchArchived() { return { threads: new Map(archives.map((f) => [f.id, f])) }; },
      async create(options) {
        salon.creations.push(options.name);
        if (creation) return creation;
        const fil = faitFil({ id: `nouveau-${salon.creations.length}`, name: options.name });
        actifs.push(fil);
        return fil;
      },
    },
  };
  return salon;
}

// Serveur fictif : le salon des logs, les rôles connus et un membre qui peut recevoir un rôle.
function faitServeur(salon, roles = new Map()) {
  return {
    id: SERVEUR,
    channels: { cache: new Map(salon ? [[SALON_LOGS, salon]] : []) },
    roles: { cache: roles, fetch: async () => null },
    members: { fetch: async () => ({ roles: { add: async () => {} } }) },
  };
}

function faitMembre() {
  return { id: MEMBRE_ID, username: "Alice", displayAvatarURL: () => "https://cdn.example.test/alice.png" };
}

// Valeur d'un champ de l'embed, par son nom.
function champ(embed, nom) {
  return embed.toJSON().fields.find((f) => f.name === nom)?.value;
}

// Remplace des méthodes le temps d'une fonction, puis les rétablit, même si elle échoue.
async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

const silenceConsole = [console, "error", (...args) => { erreursConsole.push(args); }];
const configurationAvecSalon = [ServerConfig, "findOne", async () => ({ logChannelID: SALON_LOGS })];
const compteDevant = [User, "countDocuments", async (filtre) => { filtresClassement.push(filtre); return 2; }];

// Pour le journal seul : salon des logs configuré, deux membres devant, erreurs silencieuses.
function surJournal() {
  return [configurationAvecSalon, compteDevant, silenceConsole];
}

function argsAchat(salon) {
  return { guild: faitServeur(salon), membre: faitMembre(), article: PILOTE, profil: PROFIL, soldeAvant: 200, bilan: BILAN };
}

// Profil fictif qui suit la base : le débit ne passe que si le solde suffit, et $inc, $push et $pull sont appliqués.
function faitProfilEnBase(falconix) {
  const etat = { ...PROFIL, falconix, achats: [] };
  const appliquer = (maj) => {
    for (const [champ, delta] of Object.entries(maj.$inc ?? {})) etat[champ] = (Number(etat[champ]) || 0) + delta;
    if (maj.$push?.achats) etat.achats = [...etat.achats, maj.$push.achats];
    if (maj.$pull?.achats) {
      const retire = maj.$pull.achats;
      etat.achats = etat.achats.filter((a) => a.articleID !== retire.articleID || a.achatLe !== retire.achatLe);
    }
  };
  return {
    etat,
    findOne: async () => ({ ...etat, achats: [...etat.achats] }),
    findOneAndUpdate: async (filtre, maj) => {
      if (etat.falconix < filtre.falconix.$gte) return null; // la base refuse le débit si le solde ne suffit pas
      appliquer(maj);
      return { ...etat, achats: [...etat.achats] };
    },
    updateOne: async (filtre, maj) => { appliquer(maj); return {}; },
  };
}

// Remplacements pour un achat complet : une boutique d'un article, un profil en base, un salon des logs configuré.
function enBase(profil) {
  return [
    [Boutique, "findOne", () => ({ lean: async () => ({ serverID: SERVEUR, titre: "Test", imageURL: null, articles: [PILOTE] }) })],
    [User, "findOne", profil.findOne],
    [User, "findOneAndUpdate", profil.findOneAndUpdate],
    [User, "updateOne", profil.updateOne],
    compteDevant,
    configurationAvecSalon,
    silenceConsole,
  ];
}

// Interaction du menu d'achat : le membre choisit l'article dans la vitrine.
function faitInteraction({ articleID, salon, roles }) {
  const reponses = [];
  const interaction = {
    customId: "BOUTIQUE_ACHAT",
    values: [articleID],
    user: faitMembre(),
    guild: faitServeur(salon, roles),
    isButton: () => false,
    isStringSelectMenu: () => true,
    deferUpdate: async () => {},
    editReply: async (contenu) => { reponses.push({ type: "editReply", contenu }); return {}; },
    followUp: async (contenu) => { reponses.push({ type: "followUp", contenu }); return {}; },
  };
  return { interaction, reponses };
}

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

test("le premier achat crée le fil « boutique » dans le salon des logs et y poste l'achat", async () => {
  const salon = faitSalon();
  const publie = await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(salon)));
  assert.strictEqual(publie, true);
  assert.deepStrictEqual(salon.creations, ["boutique"]);
  assert.deepStrictEqual(envois().map((a) => a.fil), ["nouveau-1"]);
});

test("un fil « boutique » actif est réutilisé, sans en créer un autre", async () => {
  const salon = faitSalon({ actifs: [faitFil({ id: "fil-actif" })] });
  await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(salon)));
  assert.deepStrictEqual(salon.creations, []);
  assert.deepStrictEqual(envois().map((a) => a.fil), ["fil-actif"]);
});

test("un fil « boutique » archivé est retrouvé, désarchivé avant l'envoi, sans création", async () => {
  const salon = faitSalon({ archives: [faitFil({ id: "fil-vieux", archive: true })] });
  const publie = await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(salon)));
  assert.strictEqual(publie, true);
  assert.deepStrictEqual(salon.creations, []);
  assert.deepStrictEqual(actions.map((a) => `${a.type}:${a.fil}`), ["desarchivage:fil-vieux", "envoi:fil-vieux"]);
});

test("sans salon des logs configuré, ou si le salon est introuvable, rien n'est créé ni publié", async () => {
  const salon = faitSalon();
  const sansConfiguration = await avecFaux(
    [[ServerConfig, "findOne", async () => null], silenceConsole],
    () => journalBoutique.journaliserAchat(argsAchat(salon))
  );
  const salonAbsent = await avecFaux(
    [[ServerConfig, "findOne", async () => ({ logChannelID: "100000000000000099" })], silenceConsole],
    () => journalBoutique.journaliserAchat(argsAchat(salon))
  );
  assert.strictEqual(sansConfiguration, false);
  assert.strictEqual(salonAbsent, false);
  assert.deepStrictEqual(salon.creations, []);
  assert.deepStrictEqual(actions, []);
});

test("un échec d'envoi n'est pas propagé : le journal renvoie false et signale l'erreur", async () => {
  const salon = faitSalon({ creation: faitFil({ id: "fil-refuse", envoiRefuse: new Error("Missing Permissions") }) });
  const publie = await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(salon)));
  assert.strictEqual(publie, false);
  assert.strictEqual(erreursConsole.length, 1);
  assert.match(String(erreursConsole[0][0]), /Journal impossible/);
});

test("une lecture de configuration en échec ne lève pas d'erreur", async () => {
  const publie = await avecFaux(
    [[ServerConfig, "findOne", async () => { throw new Error("base indisponible"); }], silenceConsole],
    () => journalBoutique.journaliserAchat(argsAchat(faitSalon()))
  );
  assert.strictEqual(publie, false);
  assert.strictEqual(erreursConsole.length, 1);
});

test("deux achats simultanés sur un serveur sans fil n'en créent qu'un", async () => {
  const salon = faitSalon();
  const args = argsAchat(salon);
  const resultats = await avecFaux(surJournal(), () =>
    Promise.all([journalBoutique.journaliserAchat(args), journalBoutique.journaliserAchat(args)])
  );
  assert.deepStrictEqual(resultats, [true, true]);
  assert.strictEqual(salon.creations.length, 1, "un seul fil doit être créé");
  assert.deepStrictEqual(envois().map((a) => a.fil), ["nouveau-1", "nouveau-1"]);
});

test("l'embed donne l'article, le solde avant et après, et toutes les statistiques du membre", async () => {
  const salon = faitSalon();
  await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(salon)));
  const publication = envois();
  assert.strictEqual(publication.length, 1);
  const { embed } = publication[0];
  assert.strictEqual(embed.toJSON().author.name, "Alice");
  assert.strictEqual(champ(embed, "Article"), `🎖️ **Rôle Pilote** · ${libelleType("role_permanent")}`);
  assert.strictEqual(champ(embed, "Prix"), `${nombre(150)} Falconix`);
  assert.strictEqual(champ(embed, "Solde"), `${nombre(200)} → ${nombre(50)} Falconix`);
  assert.strictEqual(champ(embed, "Effet"), BILAN);
  assert.strictEqual(champ(embed, "Membre"), `<@${MEMBRE_ID}> · \`${MEMBRE_ID}\``);
  assert.strictEqual(champ(embed, "Niveau"), "12");
  assert.strictEqual(champ(embed, "Prestige"), "1");
  assert.strictEqual(champ(embed, "Classement"), "3", "deux membres devant plus un");
  assert.strictEqual(champ(embed, "XP"), nombre(3450));
  assert.strictEqual(champ(embed, "XP carrière"), nombre(12300));
  assert.strictEqual(champ(embed, "Messages"), nombre(1204));
  assert.strictEqual(champ(embed, "Vocal"), "3h 12m");
  assert.strictEqual(champ(embed, "Série Daily"), "5 (record : 9)");
  assert.strictEqual(champ(embed, "Jetons de rattrapage"), "2");
  assert.strictEqual(embed.toJSON().footer.text, "Statistiques prises au moment de l'achat");
});

test("le classement compte les membres devant sur le même serveur, prestige puis XP", async () => {
  await avecFaux(surJournal(), () => journalBoutique.journaliserAchat(argsAchat(faitSalon())));
  assert.deepStrictEqual(filtresClassement, [{
    serverID: SERVEUR,
    $or: [{ prestige: { $gt: 1 } }, { prestige: 1, xp: { $gt: 3450 } }],
  }]);
});

test("le temps vocal s'écrit comme dans /rank", () => {
  assert.strictEqual(journalBoutique.formaterVocal(11520), "3h 12m");
  assert.strictEqual(journalBoutique.formaterVocal(90061), "1j 1h 1m 1s");
  assert.strictEqual(journalBoutique.formaterVocal(0), "0s");
  assert.strictEqual(journalBoutique.formaterVocal(undefined), "0s");
});

test("un achat réussi est signalé dans le fil « boutique », et le membre reçoit sa confirmation", async () => {
  const salon = faitSalon();
  const profil = faitProfilEnBase(200);
  const { interaction, reponses } = faitInteraction({
    articleID: "pilote", salon, roles: new Map([["900", { id: "900", name: "Pilote" }]]),
  });
  await avecFaux(enBase(profil), async () => {
    await boutique.gererBoutique(interaction, {});
    await attendre();
  });
  assert.strictEqual(profil.etat.falconix, 50, "le débit doit avoir eu lieu");
  assert.strictEqual(profil.etat.achats.length, 1);
  const publication = envois();
  assert.strictEqual(publication.length, 1, "un seul message dans le fil");
  assert.strictEqual(champ(publication[0].embed, "Solde"), `${nombre(200)} → ${nombre(50)} Falconix`);
  assert.strictEqual(champ(publication[0].embed, "Effet"), "Rôle **Pilote** débloqué à vie !");
  assert.ok(
    reponses.some((r) => r.type === "followUp" && /débloqué à vie/.test(r.contenu.content)),
    "la confirmation part au membre"
  );
});

test("un achat refusé pour solde insuffisant n'est pas journalisé", async () => {
  const salon = faitSalon();
  const profil = faitProfilEnBase(100);
  const { interaction, reponses } = faitInteraction({
    articleID: "pilote", salon, roles: new Map([["900", { id: "900", name: "Pilote" }]]),
  });
  await avecFaux(enBase(profil), async () => {
    await boutique.gererBoutique(interaction, {});
    await attendre();
  });
  assert.strictEqual(profil.etat.falconix, 100, "aucun débit");
  assert.strictEqual(envois().length, 0, "rien dans le fil");
  assert.ok(reponses.some((r) => r.type === "followUp" && /Il te manque/.test(r.contenu.content)));
});

test("un achat annulé (rôle introuvable) n'est pas journalisé, et les Falconix sont rendus", async () => {
  const salon = faitSalon();
  const profil = faitProfilEnBase(200);
  const { interaction, reponses } = faitInteraction({ articleID: "pilote", salon, roles: new Map() });
  await avecFaux(enBase(profil), async () => {
    await boutique.gererBoutique(interaction, {});
    await attendre();
  });
  assert.strictEqual(profil.etat.falconix, 200, "les Falconix doivent être rendus");
  assert.strictEqual(profil.etat.achats.length, 0, "l'achat doit être retiré du profil");
  assert.strictEqual(envois().length, 0, "rien dans le fil");
  assert.ok(reponses.some((r) => r.type === "followUp" && /tes Falconix t'ont été rendus/.test(r.contenu.content)));
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    actions.length = 0;
    erreursConsole.length = 0;
    filtresClassement.length = 0;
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
