// Descriptions des commandes slash : Discord refuse une description de plus de 100 caractères. Le chargeur
// (handlers/loaders/loadSlashCommands.js) s'arrête alors et ne republie plus aucune commande au démarrage.
// Ce test lit les descriptions des fichiers de commandes et les fait valider par discord.js, comme le fait le chargeur.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { SlashCommandBuilder } = require("discord.js");

const RACINE = path.join(__dirname, "..");

// `description: "…"` (commandes et options) et `setDescription("…")`, avec guillemets doubles ou simples.
const MOTIFS = [
  /description:\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1/g,
  /setDescription\(\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1/g,
];

function fichiersJs(dossier) {
  return fs.readdirSync(dossier, { withFileTypes: true }).flatMap((entree) => {
    const chemin = path.join(dossier, entree.name);
    if (entree.isDirectory()) return fichiersJs(chemin);
    return entree.name.endsWith(".js") ? [chemin] : [];
  });
}

function descriptionsDesCommandes() {
  const trouvees = [];
  for (const fichier of fichiersJs(path.join(RACINE, "commands"))) {
    const texte = fs.readFileSync(fichier, "utf8");
    for (const motif of MOTIFS) {
      for (const m of texte.matchAll(motif)) {
        trouvees.push({ fichier: path.relative(RACINE, fichier), valeur: m[2].replace(/\\(.)/g, "$1") });
      }
    }
  }
  return trouvees;
}

let echecs = 0;
function test(nom, fonction) {
  try {
    fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

process.stdout.write("Descriptions des commandes\n");

test("le validateur de discord.js refuse 101 caractères et accepte 100", () => {
  assert.throws(() => new SlashCommandBuilder().setDescription("x".repeat(101)));
  assert.doesNotThrow(() => new SlashCommandBuilder().setDescription("x".repeat(100)));
});

const trouvees = descriptionsDesCommandes();

test("les descriptions des commandes sont lues (sinon le test ne vérifie rien)", () => {
  assert.ok(trouvees.length > 0, "aucune description trouvée dans commands/");
});

test("chaque description est acceptée par discord.js (100 caractères au plus)", () => {
  const refusees = trouvees.filter(({ valeur }) => {
    try {
      new SlashCommandBuilder().setDescription(valeur);
      return false;
    } catch {
      return true;
    }
  });
  assert.deepStrictEqual(
    refusees.map(({ fichier, valeur }) => `${fichier} : ${valeur.length} caractères`),
    [],
    "descriptions refusées par discord.js"
  );
});

if (echecs) {
  process.stderr.write(`\n${echecs} test(s) en échec\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("\nTous les tests des commandes passent\n");
}
