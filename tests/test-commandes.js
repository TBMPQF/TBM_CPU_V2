// Commandes slash et démarrage. Chaque commande de commands/ doit être acceptée par discord.js (nom, description,
// options), comme le fait le chargeur au démarrage. Les fichiers sont évalués sans les dépendances du dépôt (base,
// configuration, utilitaires) : seuls discord.js et path sont réels.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Collection } = require("discord.js");
const chargerCommandes = require("../handlers/loaders/loadSlashCommands");
const { enregistrerCommandesRepubliees, enregistrerEchecCommandes } = require("../utils/demarrage");
const { reponseSante } = require("../utils/sante");

const RACINE = path.join(__dirname, "..");
const { construireCommande } = chargerCommandes;

// Dépendance remplacée par un faux qui accepte tout : une définition de commande ne s'en sert qu'à l'exécution.
const faux = new Proxy(function () {}, { get: () => faux, apply: () => faux, construct: () => faux });

function dependance(nom) {
  return nom === "discord.js" || nom === "path" ? require(nom) : faux;
}

// Évalue un fichier de commande comme Node le ferait, avec les dépendances ci-dessus.
function definitionDe(fichier) {
  const module = { exports: {} };
  const enveloppe = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {${fs.readFileSync(fichier, "utf8")}\n})`,
    { filename: fichier }
  );
  enveloppe(module.exports, dependance, module, fichier, path.dirname(fichier));
  return module.exports;
}

function fichiersJs(dossier) {
  return fs.readdirSync(dossier, { withFileTypes: true }).flatMap((entree) => {
    const chemin = path.join(dossier, entree.name);
    if (entree.isDirectory()) return fichiersJs(chemin);
    return entree.name.endsWith(".js") ? [chemin] : [];
  });
}

const commandeValide = (surcharge = {}) => ({
  name: "essai",
  description: "Une commande d'essai",
  dm: false,
  permission: "Aucune",
  options: [],
  ...surcharge,
});

let echecs = 0;
async function test(nom, fonction) {
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  process.stdout.write("Commandes de commands/\n");

  const charges = [];
  const erreursDeChargement = [];
  for (const fichier of fichiersJs(path.join(RACINE, "commands"))) {
    try {
      const definition = definitionDe(fichier);
      if (definition && typeof definition.name === "string") {
        charges.push({ fichier: path.relative(RACINE, fichier), definition });
      }
    } catch (erreur) {
      erreursDeChargement.push(`${path.relative(RACINE, fichier)} : ${erreur.message}`);
    }
  }

  await test("les fichiers de commands/ se chargent sans leurs dépendances, et il y en a", () => {
    assert.deepStrictEqual(erreursDeChargement, []);
    assert.ok(charges.length > 0, "aucune commande trouvée dans commands/");
  });

  await test("chaque commande est acceptée par discord.js : nom, description et options", () => {
    const refusees = [];
    for (const { fichier, definition } of charges) {
      try {
        construireCommande(definition);
      } catch (erreur) {
        refusees.push(`${fichier} (« ${definition.name} ») : ${erreur.message}`);
      }
    }
    assert.deepStrictEqual(refusees, [], "commandes refusées par discord.js");
  });

  process.stdout.write("Chargeur\n");

  await test("le validateur refuse une description de 101 caractères, y compris celle d'une option", () => {
    assert.throws(() => construireCommande(commandeValide({ description: "x".repeat(101) })));
    assert.throws(() =>
      construireCommande(commandeValide({ options: [{ type: 3, name: "texte", description: "x".repeat(101), required: false }] }))
    );
    assert.doesNotThrow(() => construireCommande(commandeValide({ description: "x".repeat(100) })));
  });

  await test("une commande invalide : rien n'est republié, et l'erreur nomme la commande", async () => {
    const bot = {
      commands: new Collection([
        ["ok", commandeValide()],
        ["trop-longue", commandeValide({ name: "trop-longue", description: "x".repeat(101) })],
      ]),
      token: "jeton-factice",
      user: { id: "1" },
    };
    await assert.rejects(
      chargerCommandes(bot),
      (erreur) => erreur.message.includes("« trop-longue »") && erreur.message.includes("aucune republiée")
    );
  });

  process.stdout.write("Health check\n");

  await test("/health : 503 si les commandes n'ont pas été republiées, 200 une fois republiées", () => {
    const bot = { isReady: () => true };
    enregistrerEchecCommandes(new Error("commande refusée"));
    assert.strictEqual(reponseSante(bot).code, 503);
    enregistrerCommandesRepubliees(12);
    assert.strictEqual(reponseSante(bot).code, 200);
  });

  await test("/health : 503 tant que le bot n'est pas connecté à Discord", () => {
    enregistrerCommandesRepubliees(12);
    assert.strictEqual(reponseSante({ isReady: () => false }).code, 503);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests des commandes passent\n");
  }
})();
