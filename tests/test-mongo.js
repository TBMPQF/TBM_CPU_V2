"use strict";
// Tests d'intégration sur une vraie base MongoDB (mongodb-memory-server) : index uniques, XP et débit simultanés,
// achats de la boutique, une seule session ouverte par organisateur, levée des mutes.
// Lancement : node tests/test-mongo.js (depuis la racine du dépôt). Le binaire MongoDB est téléchargé dans
// MONGOMS_DOWNLOAD_DIR (la CI le garde en cache), sauf s'il est fourni par MONGOMS_SYSTEM_BINARY.
// Les interactions Discord et le serveur sont factices.
const assert = require("assert");
const path = require("path");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const fs = require("fs");
const os = require("os");
const zlib = require("zlib");
const { BSON, ObjectId } = require("mongoose").mongo;
const { sauvegarderBase } = require("../scripts/sauvegarde-mongo");

const RACINE = path.join(__dirname, "..");
const VERSION_MONGODB = "8.3.7";
const SERVEUR = "S1";

// Les refus attendus (second achat, par exemple) sont journalisés sur la console : on les garde hors de la sortie.
const journal = [];
console.error = (...args) => journal.push(args.map(String).join(" "));
console.warn = (...args) => journal.push(args.map(String).join(" "));

// Remplace un module du dépôt par un faux dans le cache : le code testé le reçoit à son require.
// bingoFunctions est remplacé : il n'est appelé que pour le coffre, et son chargement démarre des minuteurs.
function remplacer(cheminRelatif, faux) {
  const fichier = require.resolve(path.join(RACINE, cheminRelatif));
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: faux, children: [], paths: [] };
}
remplacer("bingoFunctions.js", { ajouterXPUtilisateur: async () => true });

mongoose.set("strictQuery", true);
const User = require("../models/experience");
const Boutique = require("../models/boutique");
const Warning = require("../models/warns");
const SessionPlanifiee = require("../models/sessionPlanifiee");
const { enregistrerMessage, ajouterXp } = require("../utils/experience");
const { gererBoutique } = require("../utils/boutique");
const { libererMutesEchus, NOM_ROLE_MUTED } = require("../utils/mutes");
const CommandePersonnalisee = require("../models/commandesPersonnalisees");
const NotificationVideo = require("../models/notificationsVideo");
const EquipeTwitch = require("../models/equipeTwitch");
const JetonEventSubTwitch = require("../models/jetonEventSubTwitch");
const SearchMateMessage = require("../models/searchMate");
const { ajouterCommande, supprimerCommande } = require("../utils/commandesPersonnalisees");

const MODELES = [User, Boutique, Warning, SessionPlanifiee, CommandePersonnalisee, NotificationVideo, EquipeTwitch, JetonEventSubTwitch];
const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

// Un test bloqué (attente qui ne se termine jamais) échoue au bout de ce délai, au lieu de bloquer la CI.
const DELAI_TEST_MS = 20_000;
function avecDelai(promesse) {
  let minuterie;
  const delai = new Promise((_, rejet) => {
    minuterie = setTimeout(() => rejet(new Error(`délai dépassé (${DELAI_TEST_MS / 1000} s)`)), DELAI_TEST_MS);
  });
  return Promise.race([promesse, delai]).finally(() => clearTimeout(minuterie));
}

async function reinitialiser() {
  await Promise.all(MODELES.map((modele) => modele.deleteMany({})));
}

// Interaction de menu d'achat : enregistre ce que le bot répond au membre.
function fauxAchat(membreID, articleID, guild) {
  const reponses = [];
  const interaction = {
    guild,
    user: { id: membreID, username: "Membre" },
    customId: "BOUTIQUE_ACHAT",
    values: [articleID],
    isButton: () => false,
    isStringSelectMenu: () => true,
    deferUpdate: async () => {},
    editReply: async (contenu) => reponses.push(contenu),
    followUp: async (contenu) => reponses.push(contenu),
  };
  return { interaction, reponses };
}

// Serveur factice : les rôles et les membres sont en mémoire, les attributions sont notées.
function fauxServeur() {
  const ajouts = [];
  return {
    id: SERVEUR,
    name: "Serveur",
    roles: { cache: new Map([["R1", { id: "R1", name: "Rôle test" }]]), fetch: async () => null },
    members: {
      fetch: async (id) => ({ id, roles: { add: async (role) => ajouts.push(role.id) } }),
    },
    channels: { cache: new Map() },
    ajouts,
  };
}

const ARTICLE_JETON = { articleID: "jeton", nom: "Jeton", type: "jeton_rattrapage", prix: 100, valeur: 1, actif: true };
const ARTICLE_ROLE = { articleID: "role", nom: "Rôle", type: "role_permanent", prix: 100, roleID: "R1", actif: true };

// ---------------------------------------------------------------------------------------------------------------
// Levels : index et XP
// ---------------------------------------------------------------------------------------------------------------

test("Levels : un membre n'existe qu'une fois par serveur (index unique)", async () => {
  await User.create({ userID: "u1", serverID: SERVEUR, username: "A", serverName: "Serveur" });
  await assert.rejects(
    User.create({ userID: "u1", serverID: SERVEUR, username: "A", serverName: "Serveur" }),
    (erreur) => erreur.code === 11000
  );
  // Le même membre sur un autre serveur est un autre enregistrement.
  await User.create({ userID: "u1", serverID: "S2", username: "A", serverName: "Autre" });
});

test("XP : cinquante gains simultanés sont tous comptés", async () => {
  await User.create({ userID: "u2", serverID: SERVEUR, username: "B", serverName: "Serveur" });
  await Promise.all(Array.from({ length: 50 }, () => ajouterXp(User, { userID: "u2", serverID: SERVEUR, xp: 1 })));
  const profil = await User.findOne({ userID: "u2", serverID: SERVEUR }).lean();
  assert.strictEqual(profil.xp, 50);
  assert.strictEqual(profil.careerXP, 50);
});

test("Messages simultanés dans le délai : une seule XP est attribuée", async () => {
  const maintenant = new Date();
  await User.create({
    userID: "u3",
    serverID: SERVEUR,
    username: "C",
    serverName: "Serveur",
    lastMessageDate: new Date(maintenant.getTime() - 60_000),
  });
  const message = { userID: "u3", serverID: SERVEUR, username: "C", serverName: "Serveur", maintenant, tirage: 10 };
  const resultats = await Promise.all(Array.from({ length: 20 }, () => enregistrerMessage(User, message)));
  assert.strictEqual(resultats.filter((resultat) => resultat.gain > 0).length, 1);
  const profil = await User.findOne({ userID: "u3", serverID: SERVEUR }).lean();
  assert.strictEqual(profil.xp, 10);
  assert.strictEqual(profil.messageCount, 20);
});

test("Premier message : le membre est créé avec son XP de départ", async () => {
  const resultat = await enregistrerMessage(User, {
    userID: "u4",
    serverID: SERVEUR,
    username: "D",
    serverName: "Serveur",
    maintenant: new Date(),
    tirage: 7,
    multiplicateur: 2,
  });
  assert.strictEqual(resultat.gain, 14);
  const profil = await User.findOne({ userID: "u4", serverID: SERVEUR }).lean();
  assert.strictEqual(profil.xp, 14);
  assert.strictEqual(profil.messageCount, 1);
});

// ---------------------------------------------------------------------------------------------------------------
// Boutique : débit conditionnel
// ---------------------------------------------------------------------------------------------------------------

test("Boutique : deux achats simultanés avec un solde pour un seul ne débitent qu'une fois", async () => {
  await Boutique.create({ serverID: SERVEUR, articles: [ARTICLE_JETON] });
  await User.create({ userID: "b1", serverID: SERVEUR, username: "E", serverName: "Serveur", falconix: 150 });
  const guild = fauxServeur();
  const premier = fauxAchat("b1", "jeton", guild);
  const second = fauxAchat("b1", "jeton", guild);
  await Promise.all([gererBoutique(premier.interaction, {}), gererBoutique(second.interaction, {})]);

  const profil = await User.findOne({ userID: "b1", serverID: SERVEUR }).lean();
  assert.strictEqual(profil.falconix, 50, "le solde doit être débité une seule fois");
  assert.strictEqual(profil.jetonsRattrapage, 1);
  const refus = [...premier.reponses, ...second.reponses].filter(
    (reponse) => typeof reponse?.content === "string" && reponse.content.includes("solde a changé")
  );
  assert.strictEqual(refus.length, 1, "le second achat doit être refusé pour solde changé");
});

test("Boutique : un rôle à vie acheté deux fois en même temps n'est facturé et attribué qu'une fois", async () => {
  await Boutique.create({ serverID: SERVEUR, articles: [ARTICLE_ROLE] });
  await User.create({ userID: "b2", serverID: SERVEUR, username: "F", serverName: "Serveur", falconix: 500 });
  const guild = fauxServeur();
  const premier = fauxAchat("b2", "role", guild);
  const second = fauxAchat("b2", "role", guild);
  await Promise.all([gererBoutique(premier.interaction, {}), gererBoutique(second.interaction, {})]);

  const profil = await User.findOne({ userID: "b2", serverID: SERVEUR }).lean();
  assert.strictEqual(profil.falconix, 400);
  assert.strictEqual(profil.achats.length, 1);
  assert.deepStrictEqual(guild.ajouts, ["R1"]);
});

// ---------------------------------------------------------------------------------------------------------------
// Session planifiée : une seule session ouverte par organisateur et par serveur
// ---------------------------------------------------------------------------------------------------------------

test("Session planifiée : une seule session ouverte par organisateur et par serveur", async () => {
  const base = { channelId: "c1", guildId: "G1", organisateurId: "o1", titre: "LFG", debut: new Date(Date.now() + 3_600_000) };
  await SessionPlanifiee.create({ ...base, messageId: "m1" });
  await assert.rejects(SessionPlanifiee.create({ ...base, messageId: "m2" }), (erreur) => erreur.code === 11000);
  // Un autre serveur, ou une session close, ne compte pas.
  await SessionPlanifiee.create({ ...base, guildId: "G2", messageId: "m3" });
  await SessionPlanifiee.updateOne({ messageId: "m1" }, { termine: true });
  await SessionPlanifiee.create({ ...base, messageId: "m4" });
});

// ---------------------------------------------------------------------------------------------------------------
// Mutes : levée et effacement du casier
// ---------------------------------------------------------------------------------------------------------------

test("Mutes : un casier échu est levé et effacé, un casier en cours est gardé", async () => {
  const maintenant = Date.now();
  await Warning.create({ userId: "x1", guildId: "G1", userName: "X", guildName: "S", muteEnd: new Date(maintenant - 1000) });
  await Warning.create({ userId: "x2", guildId: "G1", userName: "Y", guildName: "S", muteEnd: new Date(maintenant + 3_600_000) });
  const retraits = [];
  const guilde = {
    roles: { cache: [{ id: "RM", name: NOM_ROLE_MUTED, delete: async () => {} }] },
    members: {
      cache: [],
      fetch: async (id) => ({ roles: { remove: async () => retraits.push(id) } }),
    },
  };
  const levees = await libererMutesEchus({ guilds: { cache: new Map([["G1", guilde]]) } }, maintenant);
  assert.strictEqual(levees, 1);
  assert.deepStrictEqual(retraits, ["x1"]);
  assert.strictEqual(await Warning.countDocuments({ userId: "x1" }), 0);
  assert.strictEqual(await Warning.countDocuments({ userId: "x2" }), 1);
});

test("Mutes : une nouvelle sanction posée pendant le passage n'est pas effacée", async () => {
  const maintenant = Date.now();
  const casier = await Warning.create({
    userId: "x3",
    guildId: "G1",
    userName: "Z",
    guildName: "S",
    muteEnd: new Date(maintenant - 1000),
  });
  const nouvelleFin = new Date(maintenant + 3_600_000);
  const guilde = {
    roles: { cache: [{ id: "RM", name: NOM_ROLE_MUTED, delete: async () => {} }] },
    members: {
      cache: [],
      fetch: async () => {
        // Une nouvelle sanction arrive pendant le passage : la date de fin change avant l'effacement du casier.
        await Warning.updateOne({ _id: casier._id }, { $set: { muteEnd: nouvelleFin } });
        return { roles: { remove: async () => {} } };
      },
    },
  };
  await libererMutesEchus({ guilds: { cache: new Map([["G1", guilde]]) } }, maintenant);
  const restant = await Warning.findById(casier._id).lean();
  assert.ok(restant, "le casier a été effacé alors qu'une nouvelle sanction venait de le remplacer");
  assert.strictEqual(restant.muteEnd.getTime(), nouvelleFin.getTime());
});

// returnDocument remplace l'option new (dépréciée depuis Mongoose 9.2) : vérifié sur une vraie base.
test("Atomique : returnDocument 'after' renvoie le document mis à jour, 'before' l'ancien", async () => {
  await User.create({ userID: "u1", username: "Un", serverID: SERVEUR, serverName: "Serveur", xp: 5 });
  const filtre = { userID: "u1", serverID: SERVEUR };
  const apres = await User.findOneAndUpdate(filtre, { $inc: { xp: 10 } }, { returnDocument: "after" });
  assert.strictEqual(apres.xp, 15, "after : la valeur après la mise à jour");
  const avant = await User.findOneAndUpdate(filtre, { $inc: { xp: 10 } }, { returnDocument: "before" });
  assert.strictEqual(avant.xp, 15, "before : la valeur avant la mise à jour");
  const relu = await User.findOne(filtre).lean();
  assert.strictEqual(relu.xp, 25);
});

test("Atomique : upsert avec returnDocument 'after' renvoie le document créé", async () => {
  const cree = await User.findOneAndUpdate(
    { userID: "u2", serverID: SERVEUR },
    { $set: { username: "Deux", serverName: "Serveur" } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
  assert.ok(cree, "le document créé est renvoyé");
  assert.strictEqual(cree.userID, "u2");
  assert.strictEqual(cree.xp, 0, "la valeur par défaut est appliquée à la création");
});

test("Sauvegarde : l'export d'une vraie base relit le même document, identifiant et types compris", async () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), "sauvegarde-mongo-"));
  try {
    const cree = await User.create({ userID: "sauv1", username: "Sauv", serverID: SERVEUR, serverName: "S", xp: 42 });
    const manifeste = await sauvegarderBase(mongoose.connection.db, dossier);
    const collection = manifeste.collections.find((c) => c.nom === User.collection.collectionName);
    assert.ok(collection, "la collection des utilisateurs doit être exportée");
    assert.strictEqual(collection.documents, 1);

    const contenu = zlib.gunzipSync(fs.readFileSync(path.join(dossier, `${collection.nom}.jsonl.gz`))).toString("utf8");
    const [ligne] = contenu.trim().split("\n");
    const relu = BSON.EJSON.parse(ligne, { relaxed: false });
    assert.ok(relu._id instanceof ObjectId, "l'identifiant doit rester un ObjectId");
    assert.strictEqual(relu._id.toHexString(), cree._id.toHexString());
    assert.strictEqual(relu.userID, "sauv1");
    assert.strictEqual(Number(relu.xp), 42);
  } finally {
    fs.rmSync(dossier, { recursive: true, force: true });
  }
});

test("Commandes personnalisées : un déclencheur n'existe qu'une fois par serveur, et une nouvelle réponse le remplace", async () => {
  await CommandePersonnalisee.init();

  const premiere = await ajouterCommande(SERVEUR, { declencheur: "Bonjour", reponse: "Salut", auteurID: "M1" });
  assert.deepStrictEqual(premiere, { ok: true, remplacee: false });
  const remplacee = await ajouterCommande(SERVEUR, { declencheur: "  bonjour ", reponse: "Coucou", auteurID: "M2" });
  assert.deepStrictEqual(remplacee, { ok: true, remplacee: true });

  const documents = await CommandePersonnalisee.find({ serverID: SERVEUR }).lean();
  assert.strictEqual(documents.length, 1);
  assert.strictEqual(documents[0].declencheur, "bonjour");
  assert.strictEqual(documents[0].reponse, "Coucou");

  // Un doublon écrit directement en base est refusé par l'index unique.
  await assert.rejects(CommandePersonnalisee.collection.insertOne({
    serverID: SERVEUR, declencheur: "bonjour", typeDeclenchement: "exact", reponse: "x", auteurID: "M3", creeLe: new Date(),
  }));

  assert.strictEqual(await supprimerCommande(SERVEUR, "BONJOUR"), true);
  assert.strictEqual(await CommandePersonnalisee.countDocuments({ serverID: SERVEUR }), 0);
});

test("Notifications vidéo : un abonnement est unique par serveur, plateforme et identifiant", async () => {
  const abonnement = (plateforme) => ({
    serverID: SERVEUR, plateforme, identifiant: "streamer", salonID: "C1", initialisee: false, dejaVus: [], enDirect: false, debutAnnonce: null,
  });
  await NotificationVideo.collection.insertOne(abonnement("kick"));
  // Même serveur, même plateforme, même identifiant : refusé par l'index unique.
  await assert.rejects(NotificationVideo.collection.insertOne(abonnement("kick")));
  // Même identifiant sur une autre plateforme : un autre abonnement.
  await NotificationVideo.collection.insertOne(abonnement("youtube"));
  assert.strictEqual(await NotificationVideo.countDocuments({ serverID: SERVEUR }), 2);
});

test("Équipes Twitch : une équipe n'est suivie qu'une fois par serveur", async () => {
  const equipe = { equipe: "livecoders", salonID: "C1", membres: [], annonces: [], initialisee: false };
  await EquipeTwitch.collection.insertOne({ ...equipe, serverID: SERVEUR });
  await assert.rejects(EquipeTwitch.collection.insertOne({ ...equipe, serverID: SERVEUR }));
  // Une autre serveur peut suivre la même équipe.
  await EquipeTwitch.collection.insertOne({ ...equipe, serverID: `${SERVEUR}-autre` });
  assert.strictEqual(await EquipeTwitch.countDocuments({ equipe: "livecoders" }), 2);
});

test("Jeton EventSub Twitch : un seul document « principal » (index unique sur cle)", async () => {
  await JetonEventSubTwitch.collection.insertOne({ cle: "principal", refreshToken: "r1", misAJourLe: new Date() });
  await assert.rejects(JetonEventSubTwitch.collection.insertOne({ cle: "principal", refreshToken: "r2", misAJourLe: new Date() }));
  assert.strictEqual(await JetonEventSubTwitch.countDocuments({}), 1);
});

test("Recherche Mate : une seule définition d'index sur createdAt, et c'est un TTL de 35 minutes", async () => {
  const definitions = SearchMateMessage.schema.indexes().filter(([champs]) => "createdAt" in champs);
  assert.strictEqual(definitions.length, 1, "une seule définition : un doublon empêche le TTL d'être créé");
  assert.strictEqual(definitions[0][1].expireAfterSeconds, 35 * 60);

  await SearchMateMessage.init();
  const surCreatedAt = (await SearchMateMessage.collection.indexes()).filter((i) => i.key && i.key.createdAt === 1);
  assert.strictEqual(surCreatedAt.length, 1);
  assert.strictEqual(surCreatedAt[0].expireAfterSeconds, 35 * 60, "l'index en base expire après 35 minutes");
});

// ---------------------------------------------------------------------------------------------------------------
// Lancement
// ---------------------------------------------------------------------------------------------------------------

(async () => {
  const serveur = await MongoMemoryServer.create({ binary: { version: VERSION_MONGODB } });
  let echecs = 0;
  try {
    await mongoose.connect(serveur.getUri());
    // Les index sont créés avant les tests : sans eux, les contraintes testées ne seraient pas vérifiées.
    await Promise.all(MODELES.map((modele) => modele.init()));
    for (const { nom, fonction } of tests) {
      await reinitialiser();
      try {
        await avecDelai(fonction());
        console.log(`  ✔ ${nom}`);
      } catch (erreur) {
        echecs++;
        console.log(`  ✘ ${nom}\n      ${erreur.message}`);
      }
    }
  } finally {
    await mongoose.disconnect();
    await serveur.stop();
  }
  if (echecs > 0) {
    console.log(`${echecs} test(s) MongoDB en échec sur ${tests.length}.`);
    process.exitCode = 1;
  } else {
    console.log(`Tous les tests MongoDB passent (${tests.length}).`);
  }
})().catch((erreur) => {
  console.log("Erreur pendant les tests MongoDB :", erreur);
  process.exitCode = 1;
});
