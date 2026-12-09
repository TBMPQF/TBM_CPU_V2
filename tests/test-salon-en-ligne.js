"use strict";
// Tests du salon vocal « En ligne » (utils/salonEnLigne.js) : compte, cadence de renommage, rechargement des
// membres, échecs et verrou. Lancement : node tests/test-salon-en-ligne.js (depuis la racine du dépôt).
// Aucun réseau : serveur et salons factices, horloge passée en paramètre.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const MIN = 60 * 1000;

const { ChannelType, PermissionFlagsBits } = require("discord.js");
const {
  mettreAJourSalonEnLigne, compterMembres, construireNom, renommageAutorise,
  NOM_SALON, CADENCE_RENOMMAGE_MS, RECHARGEMENT_MEMBRES_MS,
} = require(path.join(RACINE, "utils", "salonEnLigne.js"));

// Avertissements et erreurs de la console : notés, pour que les échecs attendus ne polluent pas la sortie.
let journal = [];
console.warn = (...args) => journal.push(["warn", args.map(String).join(" ")]);
console.error = (...args) => journal.push(["error", args.map(String).join(" ")]);
const trouve = (niveau, morceau) => journal.some(([n, texte]) => n === niveau && texte.includes(morceau));

// Chaque serveur et chaque salon a un identifiant propre : l'état du module (cadences) ne fuit pas d'un test à l'autre.
let sequence = 0;

// Collection minimale, avec les méthodes utilisées par le code (comme discord.js).
class Collec extends Map {
  filter(fn) {
    const r = new Collec();
    for (const [k, v] of this) if (fn(v, k, this)) r.set(k, v);
    return r;
  }
  find(fn) {
    for (const [k, v] of this) if (fn(v, k, this)) return v;
    return undefined;
  }
}

function membre(id, { bot = false, statut = "offline" } = {}) {
  return { id, user: { bot }, presence: { status: statut } };
}

// Salon vocal factice : chaque tentative de renommage est notée, réussie ou non.
function salon(nom) {
  return {
    id: `V${++sequence}`,
    name: nom,
    type: ChannelType.GuildVoice,
    tentatives: [],
    renommages: [],
    echecRenommage: null,
    async setName(nouveau) {
      this.tentatives.push(nouveau);
      if (this.echecRenommage) throw this.echecRenommage;
      this.renommages.push(nouveau);
      this.name = nouveau;
      return this;
    },
  };
}

// Serveur factice : membres en cache, rechargements notés (échecs programmables), salons et créations notés.
function serveur(membres) {
  const id = `G${++sequence}`;
  const cache = new Collec();
  for (const m of membres) cache.set(m.id, m);
  const salons = new Collec();
  return {
    id,
    members: {
      cache,
      rechargements: [],
      echecs: [],
      async fetch(options) {
        this.rechargements.push(options);
        if (this.echecs.length) throw this.echecs.shift();
        return cache;
      },
    },
    channels: {
      cache: salons,
      creations: [],
      async create(options) {
        this.creations.push(options);
        const nouveau = salon(options.name);
        salons.set(nouveau.id, nouveau);
        return nouveau;
      },
    },
  };
}

// Ajoute un salon « En ligne » déjà existant sur le serveur.
function ajouterSalon(s, nom) {
  const nouveau = salon(nom);
  s.channels.cache.set(nouveau.id, nouveau);
  return nouveau;
}

function delaiConnexion() {
  return Object.assign(new Error("connexion trop lente (test)"), { code: "UND_ERR_CONNECT_TIMEOUT" });
}

let echecs = 0;
async function test(nom, fonction) {
  journal = [];
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stderr.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  process.stdout.write("Compte et nom\n");

  await test("compte les humains connectés, sans les bots ni les membres hors ligne", () => {
    const s = serveur([
      membre("A", { statut: "online" }), membre("B", { statut: "idle" }), membre("C", { statut: "dnd" }),
      membre("D", { statut: "offline" }), membre("E", { statut: "online", bot: true }), membre("F"),
    ]);
    assert.deepStrictEqual(compterMembres(s), { enLigne: 3, total: 5 });
  });

  await test("le nom affiche le compte connecté et le total ; son préfixe sert à retrouver le salon", () => {
    assert.strictEqual(construireNom(12, 340), "丨𝐎n𝐋ine 12 / 340");
  });

  await test("renommageAutorise : refusé si le nom est déjà bon, accordé une fois la cadence écoulée", () => {
    assert.ok(CADENCE_RENOMMAGE_MS >= 5 * MIN, "moins de 5 min entre deux renommages dépasse la limite de Discord (deux par 10 min)");
    assert.strictEqual(renommageAutorise({ nomActuel: "x", nouveauNom: "x", dernierMs: null, maintenantMs: 0 }), false);
    assert.strictEqual(renommageAutorise({ nomActuel: "a", nouveauNom: "b", dernierMs: null, maintenantMs: 0 }), true);
    assert.strictEqual(renommageAutorise({ nomActuel: "a", nouveauNom: "b", dernierMs: 0, maintenantMs: CADENCE_RENOMMAGE_MS - 1 }), false);
    assert.strictEqual(renommageAutorise({ nomActuel: "a", nouveauNom: "b", dernierMs: 0, maintenantMs: CADENCE_RENOMMAGE_MS }), true);
  });

  process.stdout.write("Passages\n");

  await test("premier passage : rechargement des membres avec présences, puis renommage", async () => {
    const s = serveur([membre("A", { statut: "online" }), membre("B")]);
    const v = ajouterSalon(s, NOM_SALON);
    await mettreAJourSalonEnLigne(s, 0);
    assert.deepStrictEqual(s.members.rechargements, [{ withPresences: true }]);
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 1 / 2`]);
  });

  await test("pendant 10 min, pas de nouveau rechargement des membres", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    ajouterSalon(s, NOM_SALON);
    await mettreAJourSalonEnLigne(s, 0);
    for (let t = 1; t * MIN < RECHARGEMENT_MEMBRES_MS; t++) await mettreAJourSalonEnLigne(s, t * MIN);
    assert.strictEqual(s.members.rechargements.length, 1);
  });

  await test("après 10 min, les membres sont à nouveau rechargés", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    ajouterSalon(s, NOM_SALON);
    await mettreAJourSalonEnLigne(s, 0);
    await mettreAJourSalonEnLigne(s, RECHARGEMENT_MEMBRES_MS);
    assert.strictEqual(s.members.rechargements.length, 2);
  });

  await test("cadence : une seule tentative par cadence, et elle affiche le total du moment", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    const v = ajouterSalon(s, NOM_SALON);
    await mettreAJourSalonEnLigne(s, 0);                                   // 1 / 1
    s.members.cache.set("B", membre("B", { statut: "online" }));
    await mettreAJourSalonEnLigne(s, 1 * MIN);                             // 2 / 2 : trop tôt
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 1 / 1`]);
    s.members.cache.set("C", membre("C", { statut: "online" }));
    await mettreAJourSalonEnLigne(s, 5 * MIN);                             // 3 / 3 : cadence atteinte
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 1 / 1`, `${NOM_SALON} 3 / 3`]);
  });

  await test("nom déjà à jour : aucun renommage", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    const v = ajouterSalon(s, `${NOM_SALON} 1 / 1`);
    await mettreAJourSalonEnLigne(s, 0);
    assert.deepStrictEqual(v.tentatives, []);
  });

  await test("salon absent : créé directement avec le bon compte, masqué pour @everyone", async () => {
    const s = serveur([membre("A", { statut: "online" }), membre("B")]);
    await mettreAJourSalonEnLigne(s, 0);
    assert.strictEqual(s.channels.creations.length, 1);
    const options = s.channels.creations[0];
    assert.strictEqual(options.name, `${NOM_SALON} 1 / 2`);
    assert.strictEqual(options.type, ChannelType.GuildVoice);
    assert.deepStrictEqual(options.permissionOverwrites, [{ id: s.id, deny: [PermissionFlagsBits.ViewChannel] }]);
  });

  process.stdout.write("Échecs et verrou\n");

  await test("renommage raté : pas de remise à zéro du nom, nouvel essai seulement à la cadence", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    const v = ajouterSalon(s, NOM_SALON);
    v.echecRenommage = new Error("renommage refusé (test)");
    await mettreAJourSalonEnLigne(s, 0);                                   // échoue
    v.echecRenommage = null;
    s.members.cache.set("B", membre("B", { statut: "online" }));
    await mettreAJourSalonEnLigne(s, 1 * MIN);                             // trop tôt : rien
    assert.deepStrictEqual(v.tentatives, [`${NOM_SALON} 1 / 1`]);
    await mettreAJourSalonEnLigne(s, 5 * MIN);                             // nouvel essai, avec le bon total
    assert.deepStrictEqual(v.tentatives, [`${NOM_SALON} 1 / 1`, `${NOM_SALON} 2 / 2`]);
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 2 / 2`]);
    assert.ok(trouve("error", "renommage refusé (test)"), "l'erreur doit être journalisée");
  });

  await test("rechargement des membres en échec : le compte part du cache et le renommage a lieu", async () => {
    const s = serveur([membre("A", { statut: "online" }), membre("B")]);
    const v = ajouterSalon(s, NOM_SALON);
    s.members.echecs = [new Error("rechargement refusé (test)")];
    await mettreAJourSalonEnLigne(s, 0);
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 1 / 2`]);
    assert.ok(trouve("warn", "rechargement refusé (test)"), "l'échec doit être signalé");
  });

  await test("délai de connexion : un nouvel essai, puis le passage aboutit", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    const v = ajouterSalon(s, NOM_SALON);
    s.members.echecs = [delaiConnexion()];
    await mettreAJourSalonEnLigne(s, 0);
    assert.strictEqual(s.members.rechargements.length, 2, "le rechargement doit être retenté");
    assert.deepStrictEqual(v.renommages, [`${NOM_SALON} 1 / 1`]);
  });

  await test("deux passages simultanés pour un même serveur : un seul passage a lieu", async () => {
    const s = serveur([membre("A", { statut: "online" })]);
    ajouterSalon(s, NOM_SALON);
    let libérer;
    const attente = new Promise((resolve) => { libérer = resolve; });
    s.members.fetch = async function (options) {
      this.rechargements.push(options);
      await attente;
      return this.cache;
    };
    const premier = mettreAJourSalonEnLigne(s, 0);
    const second = mettreAJourSalonEnLigne(s, 0);
    libérer();
    await Promise.all([premier, second]);
    assert.strictEqual(s.members.rechargements.length, 1);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du salon « En ligne » passent\n");
  }
})();
