"use strict";
// Tests du salon Minecraft (utils/minecraft.js) : un seul minuteur, pause après échecs, cadence de renommage,
// panne de l'API sans passage à « OFFLINE », salon ou serveur absent. Lancement : node tests/test-minecraft.js
// (depuis la racine du dépôt). Aucun réseau : l'API, le serveur et les minuteries sont factices, et l'horloge
// est avancée à la main.
const assert = require("assert");
const path = require("path");
const { ChannelType } = require("discord.js");

const RACINE = path.join(__dirname, "..");
const {
  creerSuiviMinecraft, demarrerSuiviMinecraft, construireNom, classerErreur, delaiApresEchec, lireStatut,
  renommageAutorise, INTERVALLE_MS, CADENCE_RENOMMAGE_MS, PAUSE_MS, USER_AGENT,
} = require(path.join(RACINE, "utils", "minecraft.js"));

const SEC = 1000;
const MIN = 60 * SEC;
const DOMAINE = "serveur.exemple.test";

// Collection minimale, avec la méthode find utilisée par le code (comme discord.js).
class Collection extends Map {
  find(fonction) {
    for (const valeur of this.values()) if (fonction(valeur)) return valeur;
    return undefined;
  }
}

// Journal factice : les messages sont notés, pour vérifier ce qui serait écrit dans les logs.
function journalFactice() {
  const lignes = [];
  const noter = (niveau) => (...args) => lignes.push([niveau, args.map(String).join(" ")]);
  return {
    log: noter("log"),
    warn: noter("warn"),
    error: noter("error"),
    compter: (morceau) => lignes.filter(([, texte]) => texte.includes(morceau)).length,
  };
}

// Horloge factice : les minuteries sont notées avec leur échéance. `avancer(ms)` exécute celles qui échoient,
// une à une, en attendant la fin de chaque passage. `doublons` compte les minuteries ajoutées alors qu'une
// autre était encore en attente.
function horlogeFactice() {
  let maintenant = 0;
  let suivant = 1;
  const attente = new Map();
  return {
    doublons: 0,
    delais: [],
    maintenant: () => maintenant,
    planifier(fonction, delai) {
      if (attente.size > 0) this.doublons++;
      const id = suivant++;
      attente.set(id, { quand: maintenant + delai, fonction });
      this.delais.push(delai);
      return id;
    },
    annuler(id) {
      attente.delete(id);
    },
    enAttente: () => attente.size,
    async avancer(ms) {
      const fin = maintenant + ms;
      for (;;) {
        let proche = null;
        for (const [id, minuterie] of attente) {
          if (minuterie.quand <= fin && (proche === null || minuterie.quand < attente.get(proche).quand)) proche = id;
        }
        if (proche === null) break;
        const { quand, fonction } = attente.get(proche);
        attente.delete(proche);
        maintenant = quand;
        await fonction();
      }
      maintenant = fin;
    },
  };
}

// Réseau factice : chaque appel est noté. Les réponses se suivent dans `suite` (un objet réponse, ou une erreur à
// lancer) ; la dernière se répète une fois la suite épuisée.
function reseauFactice(suite) {
  const appels = [];
  const file = [...suite];
  const fetchImpl = async (url, options) => {
    appels.push({ url, options });
    const suivante = file.length > 1 ? file.shift() : file[0];
    if (suivante instanceof Error) throw suivante;
    return suivante;
  };
  return { appels, fetchImpl };
}

const reponseOk = (donnees) => ({ ok: true, status: 200, json: async () => donnees });

function erreurDelai() {
  const erreur = new Error("The operation was aborted due to timeout");
  erreur.name = "TimeoutError";
  return erreur;
}

// Serveur et catégorie factices. La catégorie est renommée par le vrai renommerSiChange, comme un salon Discord.
function serveurFactice(nomCategorie = "丨MINECRAFT丨 7 / 20") {
  const categorie = {
    name: nomCategorie,
    type: ChannelType.GuildCategory,
    noms: [], // chaque nom demandé à Discord, y compris les refusés
    refus: null, // erreur à lancer au prochain renommage, si elle est définie
    async setName(nom) {
      categorie.noms.push(nom);
      if (categorie.refus) throw categorie.refus;
      categorie.name = nom;
    },
  };
  const cache = new Collection();
  cache.set(1, categorie);
  return { categorie, serveur: { channels: { cache } } };
}

// Suivi prêt à l'emploi. Options : nomCategorie, sansServeur, sansCategorie, serveurDefectueux.
function montage(suite, options = {}) {
  const horloge = horlogeFactice();
  const journal = journalFactice();
  const reseau = reseauFactice(suite);
  const { categorie, serveur } = serveurFactice(options.nomCategorie);
  let obtenirServeur = () => serveur;
  if (options.sansServeur) obtenirServeur = () => undefined;
  if (options.sansCategorie) obtenirServeur = () => ({ channels: { cache: new Collection() } });
  if (options.serveurDefectueux) obtenirServeur = () => { throw new Error("salon indisponible"); };
  const suivi = creerSuiviMinecraft({
    domaine: DOMAINE,
    obtenirServeur,
    fetchImpl: reseau.fetchImpl,
    planifier: horloge.planifier.bind(horloge),
    annuler: horloge.annuler.bind(horloge),
    maintenantMs: horloge.maintenant,
    journal,
  });
  return { horloge, journal, reseau, categorie, suivi };
}

let echecs = 0;
async function test(nom, fonction) {
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stdout.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  await test("nom : compte de joueurs, maximum, valeurs manquantes, hors ligne", () => {
    assert.strictEqual(construireNom(lireStatut({ online: true, players: { online: 3, max: 20 } })), "丨MINECRAFT丨 3 / 20");
    assert.strictEqual(construireNom(lireStatut({ online: true })), "丨MINECRAFT丨 0 / ?");
    assert.strictEqual(construireNom(lireStatut({ online: false })), "丨MINECRAFT丨 OFFLINE");
  });

  await test("réponse sans « online » booléen : erreur, jamais OFFLINE", () => {
    for (const donnees of [{}, null, { online: "non" }, { online: 0 }]) {
      assert.throws(() => lireStatut(donnees), (erreur) => erreur.code === "REPONSE_INVALIDE");
    }
  });

  await test("nature des erreurs : délai, HTTP, réseau, réponse, autre", () => {
    assert.strictEqual(classerErreur(erreurDelai()), "TIMEOUT");
    assert.strictEqual(classerErreur(new Error("HTTP_429")), "HTTP_429");
    const reseau = new TypeError("fetch failed");
    reseau.cause = { code: "ENOTFOUND" };
    assert.strictEqual(classerErreur(reseau), "ENOTFOUND");
    const reponse = new Error("réponse");
    reponse.code = "REPONSE_INVALIDE";
    assert.strictEqual(classerErreur(reponse), "REPONSE_INVALIDE");
    assert.strictEqual(classerErreur(new Error("bizarre")), "INCONNUE");
  });

  await test("délais après échec : 1, 2, 4, 5 minutes, puis pause", () => {
    const delais = [1, 2, 3, 4, 5, 6].map(delaiApresEchec);
    assert.deepStrictEqual(delais, [MIN, 2 * MIN, 4 * MIN, 5 * MIN, PAUSE_MS, PAUSE_MS]);
  });

  await test("renommage : rien si le nom est bon, au plus une fois par cadence", () => {
    const base = { nomActuel: "A", nouveauNom: "B", dernierMs: 0 };
    assert.strictEqual(renommageAutorise({ ...base, nouveauNom: "A", maintenantMs: 10 * MIN }), false);
    assert.strictEqual(renommageAutorise({ ...base, maintenantMs: 4 * MIN }), false);
    assert.strictEqual(renommageAutorise({ ...base, maintenantMs: CADENCE_RENOMMAGE_MS }), true);
    assert.strictEqual(renommageAutorise({ nomActuel: "A", nouveauNom: "B", dernierMs: null, maintenantMs: 1 }), true);
  });

  await test("passage en ligne : nom mis à jour, une requête, User-Agent générique", async () => {
    const m = montage([reponseOk({ online: true, players: { online: 3, max: 20 } })]);
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    assert.strictEqual(m.categorie.name, "丨MINECRAFT丨 3 / 20");
    assert.strictEqual(m.reseau.appels.length, 1);
    assert.strictEqual(m.reseau.appels[0].url, `https://api.mcsrvstat.us/3/${DOMAINE}`);
    assert.strictEqual(m.reseau.appels[0].options.headers["User-Agent"], USER_AGENT);
    assert.ok(!/TBM|@|https?:/i.test(USER_AGENT), "le User-Agent ne contient aucune information personnelle");
    assert.strictEqual(m.horloge.delais.at(-1), INTERVALLE_MS, "passage suivant dans cinq minutes");
  });

  await test("panne longue de l'API : un seul minuteur, une seule pause annoncée", async () => {
    const m = montage([erreurDelai()]);
    m.suivi.demarrer();
    await m.horloge.avancer(3 * 60 * MIN);
    assert.strictEqual(m.horloge.doublons, 0, "jamais deux minuteries en même temps");
    assert.deepStrictEqual(m.horloge.delais.slice(0, 7), [30 * SEC, MIN, 2 * MIN, 4 * MIN, 5 * MIN, 30 * MIN, 30 * MIN]);
    assert.strictEqual(m.reseau.appels.length, 10);
    assert.strictEqual(m.journal.compter("Interrogation impossible"), 1);
    assert.strictEqual(m.journal.compter("pause"), 1);
    assert.strictEqual(m.suivi.etat().enPause, true);
  });

  await test("retour à la normale : un seul message, rythme rétabli", async () => {
    const m = montage([erreurDelai(), erreurDelai(), reponseOk({ online: true, players: { online: 2, max: 20 } })]);
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC + MIN + 2 * MIN); // passages à 30 s, 90 s et 210 s
    assert.strictEqual(m.categorie.name, "丨MINECRAFT丨 2 / 20");
    assert.strictEqual(m.journal.compter("rétabli"), 1);
    assert.strictEqual(m.suivi.etat().echecs, 0);
    assert.strictEqual(m.horloge.delais.at(-1), INTERVALLE_MS);
  });

  await test("panne de l'API : le nom garde la dernière valeur, jamais OFFLINE", async () => {
    const m = montage([reponseOk({ online: true, players: { online: 3, max: 20 } }), erreurDelai()]);
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    await m.horloge.avancer(5 * MIN);
    assert.strictEqual(m.categorie.name, "丨MINECRAFT丨 3 / 20");
    assert.deepStrictEqual(m.categorie.noms, ["丨MINECRAFT丨 3 / 20"]);
  });

  await test("réponse inattendue : le nom n'est pas touché", async () => {
    const m = montage([reponseOk({})]);
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    assert.strictEqual(m.categorie.name, "丨MINECRAFT丨 7 / 20");
    assert.strictEqual(m.categorie.noms.length, 0);
    assert.strictEqual(m.suivi.etat().echecs, 1);
    assert.strictEqual(m.journal.compter("REPONSE_INVALIDE"), 1);
  });

  await test("réponse HTTP en erreur (503) : nom conservé, nature notée", async () => {
    const m = montage([{ ok: false, status: 503, json: async () => ({}) }]);
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    assert.strictEqual(m.categorie.name, "丨MINECRAFT丨 7 / 20");
    assert.strictEqual(m.categorie.noms.length, 0);
    assert.strictEqual(m.journal.compter("HTTP_503"), 1);
  });

  await test("renommage refusé par Discord : erreur notée à part, pas un échec de l'API", async () => {
    const m = montage([reponseOk({ online: true, players: { online: 4, max: 20 } })]);
    m.categorie.refus = new Error("429 Too Many Requests");
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    assert.strictEqual(m.suivi.etat().echecs, 0);
    assert.strictEqual(m.journal.compter("Renommage impossible"), 1);
    assert.strictEqual(m.horloge.delais.at(-1), INTERVALLE_MS);
  });

  await test("serveur ou salon absent : aucun appel à l'API, passage dans cinq minutes", async () => {
    for (const options of [{ sansServeur: true }, { sansCategorie: true }]) {
      const m = montage([reponseOk({ online: true, players: { online: 1, max: 20 } })], options);
      m.suivi.demarrer();
      await m.horloge.avancer(30 * SEC);
      assert.strictEqual(m.reseau.appels.length, 0);
      assert.strictEqual(m.horloge.delais.at(-1), INTERVALLE_MS);
    }
  });

  await test("erreur inattendue pendant un passage : le minuteur continue", async () => {
    const m = montage([reponseOk({ online: true, players: { online: 1, max: 20 } })], { serveurDefectueux: true });
    m.suivi.demarrer();
    await m.horloge.avancer(30 * SEC);
    assert.strictEqual(m.journal.compter("Passage interrompu"), 1);
    assert.strictEqual(m.horloge.enAttente(), 1);
  });

  await test("démarrage répété : un seul minuteur ; arrêt : plus aucun passage", async () => {
    const m = montage([reponseOk({ online: true, players: { online: 1, max: 20 } })]);
    m.suivi.demarrer();
    m.suivi.demarrer();
    assert.strictEqual(m.horloge.enAttente(), 1);
    m.suivi.arreter();
    assert.strictEqual(m.horloge.enAttente(), 0);
    await m.horloge.avancer(10 * MIN);
    assert.strictEqual(m.reseau.appels.length, 0);
  });

  await test("domaine absent de la configuration : pas de suivi", () => {
    const avertissements = [];
    const suivi = demarrerSuiviMinecraft({
      domaine: "",
      obtenirServeur: () => undefined,
      journal: { warn: (texte) => avertissements.push(texte) },
    });
    assert.strictEqual(suivi, null);
    assert.strictEqual(avertissements.length, 1);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests du salon Minecraft passent\n");
  }
})();
