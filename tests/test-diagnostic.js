"use strict";
// Tests du diagnostic /sante (utils/diagnostic.js) : mise en forme pure, lecture non destructive de la dernière erreur
// et suivi Minecraft non lancé. Aucun réseau ni base.
// Lancement : node tests/test-diagnostic.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");
const { PermissionFlagsBits } = require("discord.js");

const RACINE = path.join(__dirname, "..");
const diagnostic = require(path.join(RACINE, "utils", "diagnostic.js"));
const erreurs = require(path.join(RACINE, "utils", "erreurs.js"));
const { etatSuiviMinecraft } = require(path.join(RACINE, "utils", "minecraft.js"));

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

// Données d'un bot en bon état ; chaque test ne modifie que ce qu'il vérifie.
function donneesSaines(surcharges = {}) {
  return {
    wsPingMs: 42,
    uptimeSecondes: 93000,
    memoireMo: 180,
    mongo: { etat: 1, pingMs: 8 },
    logs: { id: "1", salon: { name: "logs" }, manquantes: [] },
    annonces: { id: "2", salon: { name: "annonces" } },
    fil: { etat: "actif" },
    minecraft: { enPause: false, echecs: 0, dernierStatut: { enLigne: true, joueurs: 3, max: 20 } },
    derniereErreur: null,
    ...surcharges,
  };
}

test("la durée s'écrit en jours, heures, minutes ou secondes", () => {
  assert.strictEqual(diagnostic.formaterDuree(93000), "1 j 1 h");
  assert.strictEqual(diagnostic.formaterDuree(3725), "1 h 2 min");
  assert.strictEqual(diagnostic.formaterDuree(125), "2 min");
  assert.strictEqual(diagnostic.formaterDuree(42), "42 s");
  assert.strictEqual(diagnostic.formaterDuree(-5), "0 s");
});

test("l'état de la connexion MongoDB est traduit, un état inconnu est signalé", () => {
  assert.strictEqual(diagnostic.etatMongo(1), "connectée");
  assert.strictEqual(diagnostic.etatMongo(0), "déconnectée");
  assert.strictEqual(diagnostic.etatMongo(9), "inconnue");
});

test("les permissions manquantes sont listées, sans permissions connues tout manque", () => {
  assert.deepStrictEqual(diagnostic.permissionsManquantes(null), ["voir le salon", "envoyer des messages", "intégrer des liens"]);
  const sansEnvoi = { has: (flag) => flag !== PermissionFlagsBits.SendMessages };
  assert.deepStrictEqual(diagnostic.permissionsManquantes(sansEnvoi), ["envoyer des messages"]);
  assert.deepStrictEqual(diagnostic.permissionsManquantes({ has: () => true }), []);
});

test("le texte du suivi Minecraft couvre désactivé, pause, en ligne, hors ligne et non interrogé", () => {
  assert.match(diagnostic.texteMinecraft(null), /désactivé/);
  assert.strictEqual(diagnostic.texteMinecraft({ enPause: true, echecs: 5 }), "en pause après 5 échecs consécutifs");
  assert.strictEqual(diagnostic.texteMinecraft({ enPause: false, dernierStatut: { enLigne: true, joueurs: 3, max: 20 } }), "en ligne (3/20 joueurs)");
  assert.strictEqual(diagnostic.texteMinecraft({ enPause: false, dernierStatut: { enLigne: false } }), "hors ligne");
  assert.strictEqual(diagnostic.texteMinecraft({ enPause: false, dernierStatut: null }), "pas encore interrogé");
});

test("une erreur récente est affichée avec sa date relative, un texte trop long est coupé", () => {
  assert.strictEqual(diagnostic.texteErreur(null), "Aucune depuis le dernier rapport (toutes les 5 h).");
  const texte = diagnostic.texteErreur({ date: 1700000000000, texte: "x".repeat(400) });
  assert.ok(texte.startsWith("<t:1700000000:R>"));
  assert.ok(texte.length < 400, "le texte doit être coupé");
});

test("un bot en bon état n'a aucun avertissement et un embed vert", () => {
  assert.deepStrictEqual(diagnostic.listerAvertissements(donneesSaines()), []);
  const embed = diagnostic.construireEmbedSante(donneesSaines());
  assert.strictEqual(embed.data.description, "✅ Tout est opérationnel.");
  assert.strictEqual(embed.data.color, 0x43b581);
  assert.strictEqual(embed.data.fields.length, 7);
});

test("les problèmes sont signalés dans l'embed, dans l'ordre des contrôles", () => {
  const d = donneesSaines({
    mongo: { etat: 0, pingMs: null },
    logs: { id: "1", salon: { name: "logs" }, manquantes: ["envoyer des messages"] },
    fil: { etat: "illisible" },
    minecraft: { enPause: true, echecs: 5, dernierStatut: null },
  });
  assert.deepStrictEqual(diagnostic.listerAvertissements(d), [
    "base de données déconnectée",
    "permissions du salon des logs",
    "fil boutique illisible",
    "suivi Minecraft en pause",
  ]);
  const embed = diagnostic.construireEmbedSante(d);
  assert.match(embed.data.description, /base de données déconnectée/);
  assert.strictEqual(embed.data.color, 0xfaa61a);
});

test("lire la dernière erreur ne vide pas le tampon du rapport", () => {
  erreurs.viderErreurs();
  assert.strictEqual(erreurs.lireDerniereErreur(), null);
  erreurs.enregistrerErreur(["premiere"]);
  erreurs.enregistrerErreur(["seconde"]);
  assert.strictEqual(erreurs.lireDerniereErreur().texte, "seconde");
  assert.strictEqual(erreurs.lireDerniereErreur().texte, "seconde");
  assert.strictEqual(erreurs.viderErreurs().length, 2, "le rapport retrouve toutes les erreurs");
});

test("le suivi Minecraft n'est pas lu tant qu'il n'est pas lancé", () => {
  assert.strictEqual(etatSuiviMinecraft(), null);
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
