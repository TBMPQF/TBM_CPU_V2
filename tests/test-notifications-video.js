// Notifications de vidéos YouTube et de directs Kick (utils/notificationsVideo.js) : lecture du flux Atom, décisions
// silencieuses au premier passage, anti-doublon, validation des identifiants, Kick désactivé sans jeton, limite par
// serveur. La base, le bot et le réseau sont remplacés par des faux ; rien n'est envoyé ailleurs.
const assert = require("assert");
const NotificationVideo = require("../models/notificationsVideo");
const {
  MAX_PAR_SERVEUR,
  MAX_ANNONCES_PAR_PASSAGE,
  identifiantYoutube,
  slugKick,
  decoderEntites,
  lireVideos,
  decideYoutube,
  lireChainesKick,
  decideKick,
  texteAnnonceKick,
  definirJetonKick,
  kickDisponible,
  passageYoutube,
  passageKick,
  ajouterAbonnement,
  supprimerAbonnement,
  verifierDistant,
} = require("../utils/notificationsVideo");

// --- Faux de la collection ---
let lignes = [];
let compteur = 0;
const correspondFiltre = (ligne, filtre) => Object.entries(filtre).every(([cle, valeur]) => ligne[cle] === valeur);

NotificationVideo.find = (filtre) => {
  const trouvees = () => lignes.filter((ligne) => correspondFiltre(ligne, filtre)).map((ligne) => ({ ...ligne, dejaVus: [...ligne.dejaVus] }));
  return { sort() { return this; }, lean: async () => trouvees() };
};
NotificationVideo.exists = async (filtre) => (lignes.some((ligne) => correspondFiltre(ligne, filtre)) ? { _id: "present" } : null);
NotificationVideo.countDocuments = async (filtre) => lignes.filter((ligne) => correspondFiltre(ligne, filtre)).length;
NotificationVideo.updateOne = async (filtre, maj, options = {}) => {
  let ligne = lignes.find((l) => correspondFiltre(l, filtre));
  const insere = !ligne;
  if (insere) {
    if (!options.upsert) return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
    compteur++;
    ligne = { _id: `id${compteur}`, ...filtre, dejaVus: [] };
    lignes.push(ligne);
    Object.assign(ligne, maj.$setOnInsert ?? {});
  }
  Object.assign(ligne, maj.$set ?? {});
  return { acknowledged: true, matchedCount: insere ? 0 : 1, upsertedCount: insere ? 1 : 0 };
};
NotificationVideo.deleteOne = async (filtre) => {
  const avant = lignes.length;
  lignes = lignes.filter((ligne) => !correspondFiltre(ligne, filtre));
  return { acknowledged: true, deletedCount: avant - lignes.length };
};

// Bot factice : chaque salon enregistre ce qui y est envoyé.
function fauxBot(salons = ["C1"]) {
  const envois = [];
  const cache = new Map(salons.map((id) => [id, { send: async (charge) => { envois.push(charge); return {}; } }]));
  return { bot: { channels: { cache } }, envois };
}

const XML_FLUX = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <title>Chaîne de test</title>
  <entry>
    <id>yt:video:AAA111</id>
    <yt:videoId>AAA111</yt:videoId>
    <title>Tom &amp; Jerry : le retour</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=AAA111"/>
    <author><name>Chaîne de test</name></author>
    <published>2026-12-15T10:00:00+00:00</published>
  </entry>
  <entry>
    <id>yt:video:BBB222</id>
    <yt:videoId>BBB222</yt:videoId>
    <title>Deuxième vidéo</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=BBB222"/>
    <author><name>Chaîne de test</name></author>
    <published>2026-12-14T10:00:00+00:00</published>
  </entry>
</feed>`;

const tests = [];
const test = (nom, fonction) => tests.push({ nom, fonction });

const videoFactice = (numero) => ({ id: `V${numero}`, titre: `Vidéo ${numero}`, url: `https://www.youtube.com/watch?v=V${numero}`, auteur: "Chaîne" });

test("entités : les entités courantes et numériques sont décodées, les autres sont gardées", () => {
  assert.strictEqual(decoderEntites("Tom &amp; Jerry &#233; &#x41; &unknown;"), "Tom & Jerry é A &unknown;");
});

test("flux : les vidéos sont lues dans l'ordre du flux, titre et auteur décodés", () => {
  const videos = lireVideos(XML_FLUX);
  assert.deepStrictEqual(videos.map((video) => video.id), ["AAA111", "BBB222"]);
  assert.strictEqual(videos[0].titre, "Tom & Jerry : le retour");
  assert.strictEqual(videos[0].url, "https://www.youtube.com/watch?v=AAA111");
  assert.strictEqual(videos[0].auteur, "Chaîne de test");
});

test("flux : une entrée sans identifiant de vidéo est ignorée, sans erreur", () => {
  assert.deepStrictEqual(lireVideos("<feed><entry><title>sans id</title></entry></feed>"), []);
  assert.deepStrictEqual(lireVideos(null), []);
});

test("identifiant YouTube : accepté tel quel ou dans un lien de chaîne, refusé sinon", () => {
  const id = "UCabcdefghijklmnopqrstuv";
  assert.strictEqual(identifiantYoutube(id), id);
  assert.strictEqual(identifiantYoutube(`https://www.youtube.com/channel/${id}`), id);
  assert.strictEqual(identifiantYoutube("UCcourt"), null);
  assert.strictEqual(identifiantYoutube(`texte ${id} autre`), null);
  assert.strictEqual(identifiantYoutube("https://youtube.com/@chaine"), null);
});

test("nom Kick : accepté tel quel ou dans un lien kick.com, refusé sinon", () => {
  assert.strictEqual(slugKick("Ma-Chaine_1"), "ma-chaine_1");
  assert.strictEqual(slugKick("https://kick.com/Streamer?x=1"), "streamer");
  assert.strictEqual(slugKick("ab"), null);
  assert.strictEqual(slugKick("mauvais nom!"), null);
});

test("YouTube : le premier passage est silencieux et note toutes les vidéos publiées", () => {
  const resultat = decideYoutube({ initialisee: false, dejaVus: [] }, lireVideos(XML_FLUX));
  assert.deepStrictEqual(resultat.annonces, []);
  assert.strictEqual(resultat.miseAJour.initialisee, true);
  assert.deepStrictEqual(resultat.miseAJour.dejaVus, ["AAA111", "BBB222"]);
});

test("YouTube : une nouvelle vidéo est annoncée une fois, puis plus jamais", () => {
  const videos = [videoFactice(2), videoFactice(1)];
  const premier = decideYoutube({ initialisee: true, dejaVus: ["V1"] }, videos);
  assert.deepStrictEqual(premier.annonces.map((video) => video.id), ["V2"]);
  const suivant = decideYoutube({ initialisee: true, dejaVus: premier.miseAJour.dejaVus }, videos);
  assert.deepStrictEqual(suivant.annonces, []);
});

test("YouTube : plusieurs nouvelles vidéos partent de la plus ancienne, avec un plafond par passage", () => {
  const videos = [7, 6, 5, 4, 3, 2, 1].map(videoFactice); // flux : du plus récent au plus ancien
  const resultat = decideYoutube({ initialisee: true, dejaVus: [] }, videos);
  assert.strictEqual(resultat.annonces.length, MAX_ANNONCES_PAR_PASSAGE);
  assert.deepStrictEqual(resultat.annonces.map((video) => video.id), ["V3", "V4", "V5", "V6", "V7"]);
});

test("Kick : le premier passage est silencieux, même si le direct est déjà en cours", () => {
  const abonnement = { initialisee: false, enDirect: false, debutAnnonce: null };
  const resultat = decideKick(abonnement, { enDirect: true, debut: "2026-12-15T10:00:00Z" });
  assert.strictEqual(resultat.annonce, false);
  assert.deepStrictEqual(resultat.miseAJour, { initialisee: true, enDirect: true, debutAnnonce: "2026-12-15T10:00:00Z" });
});

test("Kick : un direct est annoncé au passage en ligne, une seule fois", () => {
  const debut = "2026-12-15T12:00:00Z";
  const horsLigne = { initialisee: true, enDirect: false, debutAnnonce: "2026-12-14T10:00:00Z" };
  const debutDirect = decideKick(horsLigne, { enDirect: true, debut });
  assert.strictEqual(debutDirect.annonce, true);
  const pendant = decideKick({ initialisee: true, enDirect: true, debutAnnonce: debut }, { enDirect: true, debut });
  assert.strictEqual(pendant.annonce, false);
});

test("Kick : un direct qui clignote (hors ligne puis en ligne, même début) n'est pas annoncé deux fois", () => {
  const debut = "2026-12-15T12:00:00Z";
  const apresCoupure = decideKick({ initialisee: true, enDirect: false, debutAnnonce: debut }, { enDirect: true, debut });
  assert.strictEqual(apresCoupure.annonce, false);
});

test("Kick : un nouveau direct, avec une nouvelle heure de début, est annoncé", () => {
  const nouveau = decideKick({ initialisee: true, enDirect: false, debutAnnonce: "2026-12-14T12:00:00Z" }, { enDirect: true, debut: "2026-12-15T12:00:00Z" });
  assert.strictEqual(nouveau.annonce, true);
});

test("Kick : un nouveau direct qui repart avant qu'un passage ait vu la coupure est annoncé", () => {
  const redemarrage = decideKick(
    { initialisee: true, enDirect: true, debutAnnonce: "2026-12-15T10:00:00Z" },
    { enDirect: true, debut: "2026-12-15T10:30:00Z" }
  );
  assert.strictEqual(redemarrage.annonce, true);
  assert.strictEqual(redemarrage.miseAJour.debutAnnonce, "2026-12-15T10:30:00Z");
});

test("Kick : sans heure de début, seul le passage hors ligne → en ligne est annoncé", () => {
  const continu = decideKick({ initialisee: true, enDirect: true, debutAnnonce: null }, { enDirect: true, debut: null });
  assert.strictEqual(continu.annonce, false);
  const debut = decideKick({ initialisee: true, enDirect: false, debutAnnonce: null }, { enDirect: true, debut: null });
  assert.strictEqual(debut.annonce, true);
});

test("Kick : la réponse de l'API est lue par nom de chaîne, sans entrée sans nom", () => {
  const chaines = lireChainesKick({
    data: [
      { slug: "Streamer", stream_title: "Titre", category: { name: "Jeu" }, stream: { is_live: true, start_time: "2026-12-15T10:00:00Z" } },
      { stream: { is_live: true } },
    ],
  });
  assert.deepStrictEqual([...chaines.keys()], ["streamer"]);
  assert.strictEqual(chaines.get("streamer").enDirect, true);
  assert.match(texteAnnonceKick("streamer", chaines.get("streamer")), /en direct sur Kick/);
});

test("passage YouTube : un premier passage ne publie rien, le suivant annonce la nouvelle vidéo sans mention", async () => {
  const { bot, envois } = fauxBot();
  const abonnement = { _id: "abo-yt-1", plateforme: "youtube", identifiant: "UCabcdefghijklmnopqrstuv", salonID: "C1", initialisee: false, dejaVus: [] };
  lignes.push({ serverID: "S-YT", plateforme: "youtube", identifiant: abonnement.identifiant, salonID: "C1", initialisee: false, dejaVus: [], enDirect: false, debutAnnonce: null, _id: abonnement._id });

  await passageYoutube(bot, abonnement, { lire: async () => XML_FLUX });
  assert.strictEqual(envois.length, 0, "premier passage silencieux");
  const apres = lignes.find((l) => l._id === "abo-yt-1");
  assert.strictEqual(apres.initialisee, true);
  assert.deepStrictEqual(apres.dejaVus, ["AAA111", "BBB222"]);

  const nouveauFlux = XML_FLUX.replace("<yt:videoId>AAA111", "<yt:videoId>CCC333").replace("watch?v=AAA111", "watch?v=CCC333");
  await passageYoutube(bot, { ...apres }, { lire: async () => nouveauFlux });
  assert.strictEqual(envois.length, 1);
  assert.deepStrictEqual(envois[0].allowedMentions, { parse: [] });
  assert.match(envois[0].content, /nouvelle vidéo : \*\*Tom & Jerry : le retour\*\*/);
  assert.match(envois[0].content, /watch\?v=CCC333/);
});

test("passage YouTube : un flux illisible ne change rien et n'envoie rien", async () => {
  const { bot, envois } = fauxBot();
  lignes.push({ serverID: "S-ERR", plateforme: "youtube", identifiant: "UCerreur", salonID: "C1", initialisee: true, dejaVus: ["X"], _id: "abo-err" });
  const etatAvant = JSON.stringify(lignes.find((l) => l._id === "abo-err"));
  await passageYoutube(bot, { _id: "abo-err", identifiant: "UCerreur", salonID: "C1", initialisee: true, dejaVus: ["X"] }, {
    lire: async () => { throw new Error("réseau coupé"); },
  });
  assert.strictEqual(envois.length, 0);
  assert.strictEqual(JSON.stringify(lignes.find((l) => l._id === "abo-err")), etatAvant);
});

test("passage Kick : sans réponse de l'API, rien ne change ; avec un direct, une seule annonce", async () => {
  const { bot, envois } = fauxBot();
  lignes.push({ serverID: "S-KICK", plateforme: "kick", identifiant: "streamer", salonID: "C1", initialisee: true, dejaVus: [], enDirect: false, debutAnnonce: null, _id: "abo-kick" });
  const abonnement = () => ({ ...lignes.find((l) => l._id === "abo-kick") });

  await passageKick(bot, [abonnement()], { interroger: async () => null });
  assert.strictEqual(envois.length, 0);

  const corps = { data: [{ slug: "streamer", stream_title: "Gros jeu", category: { name: "Jeu" }, stream: { is_live: true, start_time: "2026-12-15T12:00:00Z" } }] };
  await passageKick(bot, [abonnement()], { interroger: async () => corps });
  assert.strictEqual(envois.length, 1);
  assert.match(envois[0].content, /streamer\*\* est en direct sur Kick/);

  await passageKick(bot, [abonnement()], { interroger: async () => corps });
  assert.strictEqual(envois.length, 1, "le même direct n'est pas annoncé deux fois");
});

test("Kick : désactivé sans jeton, l'ajout est refusé avec la raison", async () => {
  definirJetonKick(null);
  assert.strictEqual(kickDisponible(), false);
  const resultat = await ajouterAbonnement({ serverID: "S-OFF", plateforme: "kick", saisie: "streamer", salonID: "C1", verifier: async () => true });
  assert.strictEqual(resultat.ok, false);
  assert.match(resultat.erreur, /Kick est désactivé/);
  definirJetonKick("jeton-de-test");
  assert.strictEqual(kickDisponible(), true);
  definirJetonKick(null);
});

test("ajout : identifiant invalide, chaîne introuvable, puis succès avec mise à jour du salon", async () => {
  definirJetonKick(null);
  const identifiant = "UCabcdefghijklmnopqrstuv";
  const refuse = await ajouterAbonnement({ serverID: "S-ADD", plateforme: "youtube", saisie: "pas un identifiant", salonID: "C1", verifier: async () => true });
  assert.strictEqual(refuse.ok, false);

  const introuvable = await ajouterAbonnement({ serverID: "S-ADD", plateforme: "youtube", saisie: identifiant, salonID: "C1", verifier: async () => false });
  assert.strictEqual(introuvable.ok, false);
  assert.strictEqual(lignes.filter((l) => l.serverID === "S-ADD").length, 0);

  const ajoute = await ajouterAbonnement({ serverID: "S-ADD", plateforme: "youtube", saisie: identifiant, salonID: "C1", verifier: async () => true });
  assert.deepStrictEqual(ajoute, { ok: true, identifiant, remplacee: false });
  const miseAJour = await ajouterAbonnement({ serverID: "S-ADD", plateforme: "youtube", saisie: identifiant, salonID: "C2", verifier: async () => true });
  assert.deepStrictEqual(miseAJour, { ok: true, identifiant, remplacee: true });
  const ligne = lignes.find((l) => l.serverID === "S-ADD");
  assert.strictEqual(ligne.salonID, "C2");
  assert.strictEqual(ligne.initialisee, false, "un nouvel abonnement repart d'un premier passage silencieux");
});

test("limite : au plus 10 abonnements par serveur, mais un abonnement existant peut changer de salon", async () => {
  for (let i = 0; i < MAX_PAR_SERVEUR; i++) {
    const identifiant = `UC${String.fromCharCode(97 + i).repeat(22)}`;
    const ok = await ajouterAbonnement({ serverID: "S-LIM", plateforme: "youtube", saisie: identifiant, salonID: "C1", verifier: async () => true });
    assert.strictEqual(ok.ok, true);
  }
  const en_trop = await ajouterAbonnement({ serverID: "S-LIM", plateforme: "youtube", saisie: `UC${"z".repeat(22)}`, salonID: "C1", verifier: async () => true });
  assert.strictEqual(en_trop.ok, false);
  assert.match(en_trop.erreur, /10 abonnements/);
  const existant = await ajouterAbonnement({ serverID: "S-LIM", plateforme: "youtube", saisie: `UC${"a".repeat(22)}`, salonID: "C2", verifier: async () => true });
  assert.strictEqual(existant.ok, true);
});

test("suppression : vrai une seule fois, par plateforme et identifiant", async () => {
  lignes.push({ serverID: "S-DEL", plateforme: "kick", identifiant: "streamer", salonID: "C1", _id: "abo-del" });
  assert.strictEqual(await supprimerAbonnement({ serverID: "S-DEL", plateforme: "kick", saisie: "https://kick.com/Streamer" }), true);
  assert.strictEqual(await supprimerAbonnement({ serverID: "S-DEL", plateforme: "kick", saisie: "streamer" }), false);
});

test("passage YouTube : une page qui n'est pas un flux ne change rien", async () => {
  const { bot, envois } = fauxBot();
  lignes.push({ serverID: "S-PAGE", plateforme: "youtube", identifiant: "UCpage", salonID: "C1", initialisee: false, dejaVus: [], _id: "abo-page" });
  const etatAvant = JSON.stringify(lignes.find((l) => l._id === "abo-page"));
  await passageYoutube(bot, { _id: "abo-page", identifiant: "UCpage", salonID: "C1", initialisee: false, dejaVus: [] }, {
    lire: async () => "<html>page de consentement</html>",
  });
  assert.strictEqual(envois.length, 0);
  assert.strictEqual(JSON.stringify(lignes.find((l) => l._id === "abo-page")), etatAvant);
});

test("vérification YouTube : absente (404) → faux ; panne ou page inattendue → erreur ; flux vide → vrai", async () => {
  const identifiant = "UCabcdefghijklmnopqrstuv";
  const absente = async () => { throw Object.assign(new Error("HTTP 404"), { response: { status: 404 } }); };
  assert.strictEqual(await verifierDistant("youtube", identifiant, { lire: absente }), false);
  await assert.rejects(verifierDistant("youtube", identifiant, { lire: async () => { throw new Error("réseau coupé"); } }));
  await assert.rejects(verifierDistant("youtube", identifiant, { lire: async () => "<html>blocage</html>" }));
  assert.strictEqual(await verifierDistant("youtube", identifiant, { lire: async () => "<feed xmlns=\"http://www.w3.org/2005/Atom\"></feed>" }), true);
});

test("vérification Kick : présente → vrai, absente → faux, sans réponse de l'API → erreur", async () => {
  const corps = { data: [{ slug: "streamer", stream: { is_live: false } }] };
  assert.strictEqual(await verifierDistant("kick", "streamer", { interroger: async () => corps }), true);
  assert.strictEqual(await verifierDistant("kick", "autre", { interroger: async () => corps }), false);
  await assert.rejects(verifierDistant("kick", "streamer", { interroger: async () => null }));
});

test("ajout : une plateforme qui ne répond pas est signalée, sans être prise pour une chaîne inexistante", async () => {
  const resultat = await ajouterAbonnement({
    serverID: "S-PANNE", plateforme: "youtube", saisie: "UCabcdefghijklmnopqrstuv", salonID: "C1",
    verifier: async () => { throw new Error("réseau coupé"); },
  });
  assert.strictEqual(resultat.ok, false);
  assert.match(resultat.erreur, /n'a pas répondu/);
  assert.strictEqual(lignes.filter((l) => l.serverID === "S-PANNE").length, 0);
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
    process.stderr.write(`\n${echecs} test(s) de notifications vidéo en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`\nTous les tests de notifications vidéo passent (${tests.length})\n`);
  }
})();
