// Alertes d'équipes Twitch (utils/equipesTwitch.js) : premier passage silencieux, un direct annoncé une seule fois,
// streamers déjà suivis exclus, plafond par passage, partage entre équipes d'un même serveur, relecture des membres,
// ajout et retrait. La base, Twitch et Discord sont remplacés par des faux ; rien n'est envoyé ailleurs.
const assert = require("assert");
const EquipeTwitch = require("../models/equipeTwitch");
const {
  MAX_PAR_SERVEUR,
  MAX_ANNONCES_PAR_PASSAGE,
  nomEquipe,
  lireReponseEquipe,
  decideEquipe,
  rafraichirMembresEquipes,
  passageEquipes,
  ajouterEquipe,
  retirerEquipe,
  listerEquipes,
  loginsDesEquipes,
} = require("../utils/equipesTwitch");

// --- Faux de la collection ---
let lignes = [];
let compteur = 0;
const correspond = (ligne, filtre) => Object.entries(filtre).every(([cle, valeur]) => {
  if (valeur && typeof valeur === "object" && "$in" in valeur) return valeur.$in.includes(ligne[cle]);
  return ligne[cle] === valeur;
});
const copie = (ligne) => ({ ...ligne, membres: [...(ligne.membres ?? [])], annonces: (ligne.annonces ?? []).map((a) => ({ ...a })) });

EquipeTwitch.find = (filtre) => {
  const trouvees = () => lignes.filter((ligne) => correspond(ligne, filtre)).map(copie);
  return { sort() { return this; }, lean: async () => trouvees() };
};
EquipeTwitch.exists = async (filtre) => (lignes.some((ligne) => correspond(ligne, filtre)) ? { _id: "present" } : null);
EquipeTwitch.countDocuments = async (filtre) => lignes.filter((ligne) => correspond(ligne, filtre)).length;
EquipeTwitch.updateOne = async (filtre, maj, options = {}) => {
  let ligne = lignes.find((l) => correspond(l, filtre));
  const insere = !ligne;
  if (insere) {
    if (!options.upsert) return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
    compteur++;
    ligne = { _id: `eq${compteur}`, ...filtre, membres: [], annonces: [] };
    lignes.push(ligne);
    Object.assign(ligne, maj.$setOnInsert ?? {});
  }
  Object.assign(ligne, maj.$set ?? {});
  return { acknowledged: true, matchedCount: insere ? 0 : 1, upsertedCount: insere ? 1 : 0 };
};
EquipeTwitch.deleteOne = async (filtre) => {
  const avant = lignes.length;
  lignes = lignes.filter((ligne) => !correspond(ligne, filtre));
  return { acknowledged: true, deletedCount: avant - lignes.length };
};

// Bot factice : chaque salon enregistre ce qui y est envoyé.
function fauxBot(salons = ["C1"]) {
  const envois = [];
  const cache = new Map(salons.map((id) => [id, { send: async (charge) => { envois.push(charge); return {}; } }]));
  return { bot: { channels: { cache } }, envois };
}

// Flux Twitch tel que renvoyé par Get Streams.
const flux = (login, debut) => ({ user_login: login, user_name: login.toUpperCase(), title: "Titre", game_name: "Jeu", started_at: debut });

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

test("nom d'équipe : accepté tel quel ou dans un lien twitch.tv/team, refusé sinon", () => {
  assert.strictEqual(nomEquipe("Live_Coders"), "live_coders");
  assert.strictEqual(nomEquipe("https://www.twitch.tv/team/livecoders/members"), "livecoders");
  assert.strictEqual(nomEquipe("a"), null);
  assert.strictEqual(nomEquipe("mauvais nom!"), null);
});

test("API Teams : l'équipe et ses membres sont lus ; une équipe absente est signalée", () => {
  const corps = {
    data: [{
      team_name: "livecoders",
      team_display_name: "Live Coders",
      users: [
        { user_id: "1", user_name: "MasterMndio", user_login: "mastermndio" },
        { user_id: "2", user_name: "JenniNexus", user_login: "jenninexus" },
      ],
    }],
  };
  assert.deepStrictEqual(lireReponseEquipe(corps, "livecoders"), {
    statut: "ok", nomAffiche: "Live Coders", membres: ["mastermndio", "jenninexus"],
  });
  assert.deepStrictEqual(lireReponseEquipe({ data: [{ team_name: "vide", team_display_name: "Vide" }] }, "vide"), {
    statut: "ok", nomAffiche: "Vide", membres: [],
  });
  assert.deepStrictEqual(lireReponseEquipe({ data: [] }, "rien"), { statut: "introuvable" });
});

test("premier passage : silencieux et note les directs en cours ; sans réponse complète, rien n'est noté", () => {
  const abonnement = { initialisee: false, membres: ["alice", "bob"], annonces: [] };
  const incomplet = decideEquipe(abonnement, new Map([["alice", flux("alice", "2026-12-15T10:00:00Z")]]), new Set());
  assert.strictEqual(incomplet.miseAJour, null);
  const complet = decideEquipe(abonnement, new Map([["alice", flux("alice", "2026-12-15T10:00:00Z")], ["bob", null]]), new Set());
  assert.deepStrictEqual(complet.lot, []);
  assert.deepStrictEqual(complet.miseAJour, { initialisee: true, annonces: [{ login: "alice", debut: "2026-12-15T10:00:00Z" }] });
});

test("directs : un nouveau direct est annoncé une fois ; même début jamais annoncé deux fois, même après une coupure", () => {
  const debut = "2026-12-15T12:00:00Z";
  const reponses = new Map([["alice", flux("alice", debut)], ["bob", null]]);
  const premier = decideEquipe({ initialisee: true, membres: ["alice", "bob"], annonces: [] }, reponses, new Set());
  assert.deepStrictEqual(premier.lot.map((direct) => direct.login), ["alice"]);
  const etat = premier.miseAJour.annonces;
  const coupure = decideEquipe(
    { initialisee: true, membres: ["alice", "bob"], annonces: etat },
    new Map([["alice", null], ["bob", null]]),
    new Set()
  );
  assert.deepStrictEqual(coupure.lot, []);
  const retour = decideEquipe({ initialisee: true, membres: ["alice", "bob"], annonces: etat }, reponses, new Set());
  assert.deepStrictEqual(retour.lot, []);
  const nouveau = decideEquipe(
    { initialisee: true, membres: ["alice", "bob"], annonces: etat },
    new Map([["alice", flux("alice", "2026-12-15T18:00:00Z")]]),
    new Set()
  );
  assert.deepStrictEqual(nouveau.lot.map((direct) => direct.login), ["alice"]);
});

test("streamers déjà suivis sur le serveur : pas d'annonce ici", () => {
  const resultat = decideEquipe(
    { initialisee: true, membres: ["alice", "bob"], annonces: [] },
    new Map([["alice", flux("alice", "d1")], ["bob", flux("bob", "d2")]]),
    new Set(["alice"])
  );
  assert.deepStrictEqual(resultat.lot.map((direct) => direct.login), ["bob"]);
});

test("plafond : au plus MAX_ANNONCES_PAR_PASSAGE directs par passage, le reste au passage suivant", () => {
  const membres = ["a", "b", "c", "d", "e", "f", "g"];
  const reponses = new Map(membres.map((login) => [login, flux(login, `debut-${login}`)]));
  const premier = decideEquipe({ initialisee: true, membres, annonces: [] }, reponses, new Set());
  assert.strictEqual(premier.lot.length, MAX_ANNONCES_PAR_PASSAGE);
  const suivant = decideEquipe({ initialisee: true, membres, annonces: premier.miseAJour.annonces }, reponses, new Set());
  assert.deepStrictEqual(suivant.lot.map((direct) => direct.login), ["f", "g"]);
});

test("passage : l'annonce part une fois, sans mention notifiée, et l'état est mis à jour", async () => {
  lignes = [{
    _id: "eq1", serverID: "S1", equipe: "livecoders", nomAffiche: "Live Coders", salonID: "C1",
    membres: ["alice"], initialisee: true, annonces: [], membresLe: new Date(),
  }];
  const { bot, envois } = fauxBot();
  const reponses = new Map([["alice", flux("alice", "2026-12-15T12:00:00Z")]]);
  await passageEquipes({ bot, serverIDs: ["S1"], reponses });
  assert.strictEqual(envois.length, 1);
  assert.deepStrictEqual(envois[0].allowedMentions, { parse: [] });
  assert.match(envois[0].content, /\*\*ALICE\*\* est en direct sur Twitch \(équipe Live Coders\)/);
  assert.match(envois[0].content, /https:\/\/twitch\.tv\/alice/);
  await passageEquipes({ bot, serverIDs: ["S1"], reponses });
  assert.strictEqual(envois.length, 1, "pas de deuxième annonce pour le même direct");
});

test("passage : salon introuvable → rien n'est envoyé ni noté, le passage suivant réessaiera", async () => {
  lignes = [{
    _id: "eq2", serverID: "S2", equipe: "vide", nomAffiche: "", salonID: "C-supprime",
    membres: ["alice"], initialisee: true, annonces: [],
  }];
  const { bot, envois } = fauxBot(["C1"]);
  await passageEquipes({ bot, serverIDs: ["S2"], reponses: new Map([["alice", flux("alice", "d1")]]) });
  assert.strictEqual(envois.length, 0);
  assert.deepStrictEqual(lignes.find((l) => l._id === "eq2").annonces, []);
});

test("passage : deux équipes d'un même serveur qui partagent un membre donnent un seul message, et les deux états sont notés", async () => {
  lignes = [
    { _id: "eq3", serverID: "S3", equipe: "equipe_a", nomAffiche: "A", salonID: "C1", membres: ["alice"], initialisee: true, annonces: [] },
    { _id: "eq4", serverID: "S3", equipe: "equipe_b", nomAffiche: "B", salonID: "C1", membres: ["alice"], initialisee: true, annonces: [] },
  ];
  const { bot, envois } = fauxBot();
  await passageEquipes({ bot, serverIDs: ["S3"], reponses: new Map([["alice", flux("alice", "d1")]]) });
  assert.strictEqual(envois.length, 1);
  assert.deepStrictEqual(lignes.find((l) => l._id === "eq4").annonces, [{ login: "alice", debut: "d1" }]);
});

test("membres : relus après 30 minutes seulement ; un départ retire son état ; Twitch muet ne change rien", async () => {
  const maintenant = Date.parse("2026-12-15T12:00:00Z");
  lignes = [{
    _id: "eq5", serverID: "S5", equipe: "livecoders", salonID: "C1", membres: ["alice", "bob"],
    membresLe: new Date(maintenant - 10 * 60 * 1000), initialisee: true,
    annonces: [{ login: "alice", debut: "d1" }, { login: "bob", debut: "d2" }],
  }];
  const appels = [];
  const lire = async (equipe) => {
    appels.push(equipe);
    return { statut: "ok", nomAffiche: "Live Coders", membres: ["alice", "carole"] };
  };
  await rafraichirMembresEquipes({ serverIDs: ["S5"], lire, maintenant });
  assert.deepStrictEqual(appels, [], "moins de 30 minutes : pas d'appel");
  await rafraichirMembresEquipes({ serverIDs: ["S5"], lire, maintenant: maintenant + 25 * 60 * 1000 });
  assert.deepStrictEqual(appels, ["livecoders"]);
  const ligne = lignes.find((l) => l._id === "eq5");
  assert.deepStrictEqual(ligne.membres, ["alice", "carole"]);
  assert.deepStrictEqual(ligne.annonces, [{ login: "alice", debut: "d1" }], "l'état de bob, parti de l'équipe, est retiré");
  await rafraichirMembresEquipes({
    serverIDs: ["S5"],
    lire: async () => ({ statut: "indisponible" }),
    maintenant: maintenant + 60 * 60 * 1000,
  });
  assert.deepStrictEqual(lignes.find((l) => l._id === "eq5").membres, ["alice", "carole"], "Twitch muet : liste conservée");
});

test("ajout : nom invalide, équipe introuvable et Twitch muet sont refusés ; le succès enregistre les membres", async () => {
  lignes = [];
  const okPour = async () => ({ statut: "ok", nomAffiche: "Live Coders", membres: ["alice", "bob"] });
  const nomInvalide = await ajouterEquipe({ serverID: "S6", saisie: "!!", salonID: "C1", lire: okPour });
  assert.strictEqual(nomInvalide.ok, false);
  const introuvable = await ajouterEquipe({
    serverID: "S6", saisie: "livecoders", salonID: "C1", lire: async () => ({ statut: "introuvable" }),
  });
  assert.strictEqual(introuvable.ok, false);
  assert.match(introuvable.erreur, /introuvable/);
  const muet = await ajouterEquipe({
    serverID: "S6", saisie: "livecoders", salonID: "C1", lire: async () => ({ statut: "indisponible" }),
  });
  assert.strictEqual(muet.ok, false);
  assert.match(muet.erreur, /n'a pas répondu/);
  assert.strictEqual(lignes.length, 0, "aucun abonnement créé en cas d'échec");
  const ajoute = await ajouterEquipe({ serverID: "S6", saisie: "livecoders", salonID: "C1", lire: okPour });
  assert.deepStrictEqual(ajoute, { ok: true, equipe: "livecoders", nomAffiche: "Live Coders", membres: 2, remplacee: false });
  assert.deepStrictEqual(lignes[0].membres, ["alice", "bob"]);
  assert.strictEqual(lignes[0].initialisee, false, "un nouvel abonnement repart d'un premier passage silencieux");
});

test("limite : MAX_PAR_SERVEUR équipes par serveur ; une équipe déjà suivie change de salon sans perdre ses annonces", async () => {
  lignes = [];
  const ok = async () => ({ statut: "ok", nomAffiche: "X", membres: ["alice"] });
  for (let i = 0; i < MAX_PAR_SERVEUR; i++) {
    const resultat = await ajouterEquipe({ serverID: "S7", saisie: `equipe_${i}`, salonID: "C1", lire: ok });
    assert.strictEqual(resultat.ok, true);
  }
  const enTrop = await ajouterEquipe({ serverID: "S7", saisie: "encore", salonID: "C1", lire: ok });
  assert.strictEqual(enTrop.ok, false);
  assert.match(enTrop.erreur, /déjà 5 équipes/);
  lignes.find((l) => l.equipe === "equipe_0").annonces = [{ login: "alice", debut: "d1" }];
  const remplacee = await ajouterEquipe({ serverID: "S7", saisie: "equipe_0", salonID: "C2", lire: ok });
  assert.deepStrictEqual(remplacee, { ok: true, equipe: "equipe_0", nomAffiche: "X", membres: 1, remplacee: true });
  const ligne = lignes.find((l) => l.equipe === "equipe_0");
  assert.strictEqual(ligne.salonID, "C2");
  assert.deepStrictEqual(ligne.annonces, [{ login: "alice", debut: "d1" }]);
});

test("liste, retrait et membres suivis : un retrait réussit une seule fois ; les logins sont dédupliqués", async () => {
  lignes = [
    { _id: "l1", serverID: "S8", equipe: "a_team", membres: ["alice", "bob"], creeLe: new Date(1) },
    { _id: "l2", serverID: "S8", equipe: "b_team", membres: ["bob", "carole"], creeLe: new Date(2) },
  ];
  assert.deepStrictEqual((await loginsDesEquipes(["S8"])).sort(), ["alice", "bob", "carole"]);
  assert.deepStrictEqual((await listerEquipes("S8")).map((equipe) => equipe.equipe), ["a_team", "b_team"]);
  assert.strictEqual(await retirerEquipe({ serverID: "S8", saisie: "https://www.twitch.tv/team/A_Team" }), true);
  assert.strictEqual(await retirerEquipe({ serverID: "S8", saisie: "a_team" }), false);
});

(async () => {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    lignes = [];
    try {
      await fonction();
      process.stdout.write(`✔ ${nom}\n`);
    } catch (erreur) {
      echecs++;
      process.stderr.write(`✘ ${nom}\n${erreur.stack}\n`);
    }
  }
  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) d'équipes Twitch en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`\nTous les tests d'équipes Twitch passent (${tests.length})\n`);
  }
})();
