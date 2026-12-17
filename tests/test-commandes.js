// Commandes slash et démarrage. Chaque commande de commands/ doit être acceptée par discord.js (nom, description,
// options), comme le fait le chargeur au démarrage. Les fichiers sont évalués sans les dépendances du dépôt (base,
// configuration, utilitaires) : seuls discord.js et path sont réels. Discord et la base sont remplacés par des faux.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Collection, Routes } = require("discord.js");
const chargerCommandes = require("../handlers/loaders/loadSlashCommands");
const { enregistrerCommandesRepubliees, enregistrerEchecCommandes, enregistrerServeurCommandes } = require("../utils/demarrage");
const { reponseSante } = require("../utils/sante");

const RACINE = path.join(__dirname, "..");
const { construireCommande, chargerCommandesPourServeur } = chargerCommandes;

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

const routeServeur = (serveurID) => Routes.applicationGuildCommands("1", serveurID);
const routeGlobale = Routes.applicationCommands("1");

// Bot factice : des commandes, et les serveurs où il est présent ([identifiant, nom]).
function botAvec(serveurs, commandes = [["essai", commandeValide()], ["autre", commandeValide({ name: "autre" })]]) {
  return {
    commands: new Collection(commandes),
    token: "jeton-factice",
    user: { id: "1" },
    guilds: { cache: new Collection(serveurs.map(([id, nom]) => [id, { id, name: nom }])) },
  };
}

// Discord factice : note chaque envoi ; les routes de `refuses` répondent par une erreur.
function discordFactice({ refuses = [] } = {}) {
  const envois = [];
  return {
    envois,
    rest: {
      async put(route, { body }) {
        envois.push({ route, body });
        if (refuses.includes(route)) throw new Error("Missing Access");
        return body;
      },
    },
  };
}

// Base factice : l'empreinte publiée pour chaque serveur.
function stockageFactice() {
  const empreintes = new Map();
  return {
    empreintes,
    async lire(serveurID) {
      return empreintes.get(serveurID) ?? null;
    },
    async ecrire(serveurID, empreinte) {
      empreintes.set(serveurID, empreinte);
    },
  };
}

const bilanSansEchec = { nombreCommandes: 12, misesAJour: 12, inchangees: 0, echecs: [] };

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

  await test("aucune commande n'est ouverte aux messages privés, que les commandes par serveur ne permettent pas", () => {
    const enDM = charges.filter(({ definition }) => definition.dm !== false).map(({ definition }) => definition.name);
    assert.deepStrictEqual(enDM, [], "ces commandes ne seraient plus disponibles en message privé avec des commandes par serveur");
  });

  process.stdout.write("Chargeur\n");

  await test("le validateur refuse une description de 101 caractères, y compris celle d'une option", () => {
    assert.throws(() => construireCommande(commandeValide({ description: "x".repeat(101) })));
    assert.throws(() =>
      construireCommande(commandeValide({ options: [{ type: 3, name: "texte", description: "x".repeat(101), required: false }] }))
    );
    assert.doesNotThrow(() => construireCommande(commandeValide({ description: "x".repeat(100) })));
  });

  await test("une commande invalide : rien n'est envoyé, ni aux serveurs ni au retrait global, et l'erreur nomme la commande", async () => {
    const discord = discordFactice();
    const bot = botAvec(
      [["10", "Alpha"]],
      [["ok", commandeValide()], ["trop-longue", commandeValide({ name: "trop-longue", description: "x".repeat(101) })]]
    );
    await assert.rejects(
      chargerCommandes(bot, { rest: discord.rest, stockage: stockageFactice() }),
      (erreur) => erreur.message.includes("« trop-longue »") && erreur.message.includes("aucune republiée")
    );
    assert.deepStrictEqual(discord.envois, []);
  });

  process.stdout.write("Publication par serveur\n");

  await test("chaque serveur reçoit la liste, puis les commandes globales sont retirées", async () => {
    const discord = discordFactice();
    const bilan = await chargerCommandes(botAvec([["10", "Alpha"], ["20", "Beta"]]), {
      rest: discord.rest,
      stockage: stockageFactice(),
    });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeServeur("10"), routeServeur("20"), routeGlobale]);
    assert.deepStrictEqual(discord.envois[0].body.map((commande) => commande.name), ["autre", "essai"]);
    assert.deepStrictEqual(discord.envois[2].body, []);
    assert.deepStrictEqual(bilan, { nombreCommandes: 2, misesAJour: 2, inchangees: 0, echecs: [] });
  });

  await test("un serveur dont la liste est déjà à jour n'est pas republié", async () => {
    const stockage = stockageFactice();
    const bot = botAvec([["10", "Alpha"], ["20", "Beta"]]);
    await chargerCommandes(bot, { rest: discordFactice().rest, stockage });

    const discord = discordFactice();
    const bilan = await chargerCommandes(bot, { rest: discord.rest, stockage });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeGlobale]);
    assert.deepStrictEqual(bilan, { nombreCommandes: 2, misesAJour: 0, inchangees: 2, echecs: [] });
  });

  await test("une commande modifiée : la liste est republiée sur chaque serveur", async () => {
    const stockage = stockageFactice();
    await chargerCommandes(botAvec([["10", "Alpha"]]), { rest: discordFactice().rest, stockage });

    const discord = discordFactice();
    const modifie = botAvec([["10", "Alpha"]], [
      ["essai", commandeValide({ description: "Une autre description" })],
      ["autre", commandeValide({ name: "autre" })],
    ]);
    await chargerCommandes(modifie, { rest: discord.rest, stockage });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeServeur("10"), routeGlobale]);
  });

  await test("l'ordre de chargement des commandes ne change pas l'empreinte", async () => {
    const stockage = stockageFactice();
    await chargerCommandes(botAvec([["10", "Alpha"]]), { rest: discordFactice().rest, stockage });

    const discord = discordFactice();
    const inverse = botAvec([["10", "Alpha"]], [
      ["autre", commandeValide({ name: "autre" })],
      ["essai", commandeValide()],
    ]);
    await chargerCommandes(inverse, { rest: discord.rest, stockage });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeGlobale]);
  });

  await test("une erreur sur un serveur n'arrête pas les autres : elle est notée, et les commandes globales sont retirées", async () => {
    const stockage = stockageFactice();
    const discord = discordFactice({ refuses: [routeServeur("10")] });
    const bilan = await chargerCommandes(botAvec([["10", "Alpha"], ["20", "Beta"]]), { rest: discord.rest, stockage });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeServeur("10"), routeServeur("20"), routeGlobale]);
    assert.deepStrictEqual(bilan.echecs, [{ serveurID: "10", erreur: "Missing Access" }]);
    assert.strictEqual(bilan.misesAJour, 1);
    assert.strictEqual(stockage.empreintes.has("10"), false, "un serveur en échec ne doit pas être marqué à jour");
    assert.strictEqual(stockage.empreintes.has("20"), true);
  });

  await test("un serveur en échec est republié au démarrage suivant, sans toucher aux autres", async () => {
    const stockage = stockageFactice();
    const bot = botAvec([["10", "Alpha"], ["20", "Beta"]]);
    await chargerCommandes(bot, { rest: discordFactice({ refuses: [routeServeur("10")] }).rest, stockage });

    const discord = discordFactice();
    await chargerCommandes(bot, { rest: discord.rest, stockage });
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeServeur("10"), routeGlobale]);
  });

  await test("nouveau serveur (guildCreate) : seul ce serveur reçoit la liste", async () => {
    const discord = discordFactice();
    const bot = botAvec([["10", "Alpha"], ["30", "Gamma"]]);
    const statut = await chargerCommandesPourServeur(bot, { id: "30", name: "Gamma" }, {
      rest: discord.rest,
      stockage: stockageFactice(),
    });
    assert.strictEqual(statut, "publiee");
    assert.deepStrictEqual(discord.envois.map((envoi) => envoi.route), [routeServeur("30")]);
  });

  process.stdout.write("Health check\n");

  await test("/health : 503 si les commandes n'ont pas été publiées, 200 une fois publiées", () => {
    const bot = { isReady: () => true };
    enregistrerEchecCommandes(new Error("commande refusée"));
    assert.strictEqual(reponseSante(bot).code, 503);
    enregistrerCommandesRepubliees(bilanSansEchec);
    assert.strictEqual(reponseSante(bot).code, 200);
  });

  await test("/health : 503 tant que le bot n'est pas connecté à Discord", () => {
    enregistrerCommandesRepubliees(bilanSansEchec);
    assert.strictEqual(reponseSante({ isReady: () => false }).code, 503);
  });

  await test("/health : un serveur sans commandes à jour ne fait pas passer le bot au rouge, le texte en donne le nombre", () => {
    const bot = { isReady: () => true };
    enregistrerCommandesRepubliees({ ...bilanSansEchec, echecs: [{ serveurID: "10", erreur: "Missing Access" }] });
    enregistrerServeurCommandes("20", new Error("Unknown Guild"));
    const reponse = reponseSante(bot);
    assert.strictEqual(reponse.code, 200);
    assert.ok(reponse.texte.includes("sur 2 serveurs"), reponse.texte);

    enregistrerServeurCommandes("20", null);
    enregistrerServeurCommandes("10", null);
    assert.deepStrictEqual(reponseSante(bot), { code: 200, texte: "Le bot est fonctionnel" });
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests des commandes passent\n");
  }
})();
