"use strict";
// Tests des favoris de musique (❤️ et « -playlist ») : utils/musique/favoris.js, le panneau « -playlist setting »
// (utils/musique/panneauFavoris.js) et index du modèle musiqueFavori.js.
// Aucun réseau : la base est remplacée par un faux qui suit le même contrat (findOneAndDelete, create, erreur 11000).
// Lancement : node tests/test-favoris-musique.js (depuis la racine du dépôt).
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const favoris = require(path.join(RACINE, "utils", "musique", "favoris.js"));

const tests = [];
function test(nom, fonction) { tests.push({ nom, fonction }); }

const chanson = {
  id: "dQw4w9WgXcQ",
  name: "Artiste - Titre",
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  duration: 215,
  thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  uploader: { name: "Artiste" },
};

// Faux modèle : findOneAndDelete et create comme Mongoose, avec une erreur de création au choix.
function fauxFavori(initiaux = [], { erreurCreation = null } = {}) {
  const documents = [...initiaux];
  return {
    documents,
    findOneAndDelete: async (filtre) => {
      const index = documents.findIndex((d) => d.serverId === filtre.serverId && d.userId === filtre.userId && d.songKey === filtre.songKey);
      return index === -1 ? null : documents.splice(index, 1)[0];
    },
    create: async (doc) => {
      if (erreurCreation) throw erreurCreation;
      documents.push(doc);
      return doc;
    },
  };
}

test("-playlist lance dans l'ordre ; « melange » ou « shuffle » mélangent ; casse et accents ignorés", () => {
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist"), { melange: false });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("  -PLAYLIST  "), { melange: false });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist melange"), { melange: true });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist Mélange"), { melange: true });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist shuffle"), { melange: true });
});

test("une autre option est signalée ; un autre message reste une recherche", () => {
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist truc"), { invalide: true });
  assert.strictEqual(favoris.lireCommandePlaylist("makina time"), null);
  assert.strictEqual(favoris.lireCommandePlaylist("-playlistx"), null);
  assert.strictEqual(favoris.lireCommandePlaylist("-playlists melange"), null);
});

test("melangerListe garde tous les éléments et ne modifie pas la liste d'origine", () => {
  const origine = [1, 2, 3, 4, 5];
  const melangee = favoris.melangerListe(origine);
  assert.deepStrictEqual([...melangee].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(origine, [1, 2, 3, 4, 5]);
});

test("melangerListe applique Fisher-Yates : tirage fixe, résultat prévisible", () => {
  // Tirage toujours 0 : chaque élément passe en tête à tour de rôle.
  assert.deepStrictEqual(favoris.melangerListe([1, 2, 3, 4], () => 0), [2, 3, 4, 1]);
  // Tirage proche de 1 : chaque élément reste à sa place.
  assert.deepStrictEqual(favoris.melangerListe([1, 2, 3, 4], () => 0.9999), [1, 2, 3, 4]);
});

test("versFavori garde ce qu'il faut pour relancer la musique", () => {
  assert.deepStrictEqual(favoris.versFavori(chanson), {
    songKey: "dQw4w9WgXcQ",
    songId: "dQw4w9WgXcQ",
    title: "Artiste - Titre",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    duration: 215,
    thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    uploader: "Artiste",
  });
});

test("versInfoFavori rend une musique relançable : même identifiant, même titre, même adresse", () => {
  const info = favoris.versInfoFavori(favoris.versFavori(chanson));
  assert.strictEqual(info.id, chanson.id);
  assert.strictEqual(info.title, chanson.name);
  assert.strictEqual(info.webpage_url, chanson.url);
});

test("basculerFavori : une musique non aimée est ajoutée, puis retirée au clic suivant", async () => {
  const modele = fauxFavori();
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", "U1", chanson), "ajoute");
  assert.equal(modele.documents.length, 1);
  assert.deepStrictEqual(
    { serverId: modele.documents[0].serverId, userId: modele.documents[0].userId, songKey: modele.documents[0].songKey },
    { serverId: "S1", userId: "U1", songKey: "dQw4w9WgXcQ" }
  );
  assert.ok(modele.documents[0].addedAt instanceof Date, "la date d'ajout est gardée");
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", "U1", chanson), "retire");
  assert.equal(modele.documents.length, 0);
});

test("basculerFavori : un favori est propre à chaque serveur et à chaque personne", async () => {
  const modele = fauxFavori();
  await favoris.basculerFavori(modele, "S1", "U1", chanson);
  assert.strictEqual(await favoris.basculerFavori(modele, "S2", "U1", chanson), "ajoute", "autre serveur : nouveau favori");
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", "U2", chanson), "ajoute", "autre personne : nouveau favori");
  assert.equal(modele.documents.length, 3);
});

test("basculerFavori : un clic simultané (erreur 11000) ne crée pas de doublon et ne fait pas d'erreur", async () => {
  const erreur = Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
  const modele = fauxFavori([], { erreurCreation: erreur });
  assert.strictEqual(await favoris.basculerFavori(modele, "S1", "U1", chanson), "ajoute");
});

test("basculerFavori : une autre erreur de la base remonte à l'appelant", async () => {
  const modele = fauxFavori([], { erreurCreation: new Error("base indisponible") });
  await assert.rejects(() => favoris.basculerFavori(modele, "S1", "U1", chanson), /base indisponible/);
});

test("le modèle impose une seule musique par personne et par serveur (index unique)", () => {
  const Favori = require(path.join(RACINE, "models", "musiqueFavori.js"));
  const index = Favori.schema.indexes().find(([champs]) => champs.serverId === 1 && champs.userId === 1 && champs.songKey === 1);
  assert.ok(index, "index serverId + userId + songKey absent");
  assert.strictEqual(index[1].unique, true);
});

test("-playlist setting : lu comme une option à part, quelle que soit la casse", () => {
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-playlist setting"), { reglages: true });
  assert.deepStrictEqual(favoris.lireCommandePlaylist("-PLAYLIST Setting"), { reglages: true });
});

// Panneau « -playlist setting » : même contrat que le modèle (find, sort, lean, deleteMany avec $in).
const panneau = require(path.join(RACINE, "utils", "musique", "panneauFavoris.js"));
const { MessageFlags } = require("discord.js");

function fauxFavoriPanneau(initiaux) {
  const documents = initiaux.map((d) => ({ ...d }));
  const correspond = (filtre) => (d) => Object.entries(filtre).every(([champ, valeur]) => (
    valeur && typeof valeur === "object" && "$in" in valeur ? valeur.$in.includes(d[champ]) : d[champ] === valeur
  ));
  return {
    documents,
    find: (filtre) => {
      let resultats = documents.filter(correspond(filtre)).map((d) => ({ ...d }));
      const curseur = {
        sort: (ordre) => {
          const [champ, sens] = Object.entries(ordre)[0];
          resultats = resultats.sort((a, b) => (a[champ] - b[champ]) * sens);
          return curseur;
        },
        lean: async () => resultats,
      };
      return curseur;
    },
    deleteMany: async (filtre) => {
      const garder = documents.filter((d) => !correspond(filtre)(d));
      const retires = documents.length - garder.length;
      documents.splice(0, documents.length, ...garder);
      return { deletedCount: retires };
    },
  };
}

// Favoris d'une personne sur un serveur : titres « Titre 1 », « Titre 2 »… et clés « cle-<personne>-<rang> ».
function favorisDe(personne, nombre, serveur = "S1") {
  return Array.from({ length: nombre }, (_, i) => ({
    serverId: serveur,
    userId: personne,
    songKey: `cle-${personne}-${i}`,
    title: `Titre ${i + 1}`,
    duration: 180 + i,
    addedAt: new Date(Date.UTC(2024, 0, 1) + i * 1000),
  }));
}

// Clic sur un bouton ou un menu du panneau : chaque réponse est notée dans `reponses`.
// `serveur` à null : c'est un message privé, l'interaction n'a pas de serveur.
function fauxClic({ customId, auteur = "A", serveur = "S1", valeurs = null, client = undefined }) {
  const reponses = [];
  const message = { supprime: false, delete: async () => { message.supprime = true; } };
  return {
    reponses,
    customId,
    values: valeurs,
    user: { id: auteur },
    guild: serveur === null ? null : { id: serveur },
    client,
    message,
    reply: async (options) => { reponses.push({ type: "reply", ...options }); },
    deferUpdate: async () => { reponses.push({ type: "deferUpdate" }); },
    update: async (options) => { reponses.push({ type: "update", ...options }); },
  };
}

const lignesJson = (vue) => vue.components.map((ligne) => ligne.toJSON());
const piedDePage = (vue) => vue.embeds[0].toJSON().footer?.text;

test("panneau : une page montre 10 favoris, le menu propose ces 10, la navigation suit la page", () => {
  const vue = panneau.construireVue({ favoris: favorisDe("A", 25), page: 1, auteurId: "A", serveurId: "S1" });
  const [ligneMenu, ligneNavigation] = lignesJson(vue);
  assert.equal(vue.embeds[0].toJSON().description.split("\n").length, 10);
  assert.equal(ligneMenu.components[0].options.length, 10);
  assert.equal(piedDePage(vue), "Page 1/3 · 25 favoris");
  assert.equal(ligneNavigation.components[0].disabled, true, "pas de page précédente sur la première page");
  assert.equal(ligneNavigation.components[1].disabled, false);
  assert.equal(ligneNavigation.components[1].custom_id, "FAVORIS_PAGE:A:S1:2");
});

test("panneau : la dernière page n'affiche que le reste, sans page suivante", () => {
  const vue = panneau.construireVue({ favoris: favorisDe("A", 25), page: 3, auteurId: "A", serveurId: "S1" });
  const [ligneMenu, ligneNavigation] = lignesJson(vue);
  assert.equal(ligneMenu.components[0].options.length, 5);
  assert.equal(piedDePage(vue), "Page 3/3 · 25 favoris");
  assert.equal(ligneNavigation.components[1].disabled, true);
});

test("panneau : sans favori, un message et le seul bouton Fermer", () => {
  const vue = panneau.construireVue({ favoris: [], auteurId: "A", serveurId: "S1" });
  const lignes = lignesJson(vue);
  assert.equal(lignes.length, 1);
  assert.deepStrictEqual(lignes[0].components.map((bouton) => bouton.custom_id), ["FAVORIS_FERMER:A:S1"]);
  assert.match(vue.embeds[0].toJSON().description, /encore aucun favori/);
});

test("panneau : le titre donne le nom du serveur, pour savoir de quel serveur il s'agit", () => {
  const vue = panneau.construireVue({ favoris: favorisDe("A", 2), auteurId: "A", serveurId: "S1", nomServeur: "Serveur test" });
  assert.match(vue.embeds[0].toJSON().title, /Serveur test/);
});

test("panneau : un autre membre ne peut ni retirer ni feuilleter, et ses clics ne changent rien", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 3));
  const clic = fauxClic({ customId: "FAVORIS_RETIRER:A:S1:1", auteur: "B", valeurs: ["cle-A-0"] });
  assert.equal(await panneau.traiterInteractionPanneau(clic, Favori), true);
  assert.match(clic.reponses[0].content, /autre personne/);
  assert.equal(clic.reponses[0].flags, MessageFlags.Ephemeral);
  assert.equal(Favori.documents.length, 3);
});

test("panneau : le menu retire seulement les musiques choisies, puis redessine la même page", async () => {
  const Favori = fauxFavoriPanneau([...favorisDe("A", 3), ...favorisDe("B", 1)]);
  const clic = fauxClic({ customId: "FAVORIS_RETIRER:A:S1:1", valeurs: ["cle-A-0", "cle-A-2"] });
  assert.equal(await panneau.traiterInteractionPanneau(clic, Favori), true);
  assert.deepStrictEqual(Favori.documents.map((d) => d.songKey), ["cle-A-1", "cle-B-0"]);
  assert.equal(clic.reponses[0].type, "update");
  assert.equal(piedDePage(clic.reponses[0]), "Page 1/1 · 1 favori");
});

test("panneau : feuilleter ne retire rien et affiche la page demandée", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 25));
  const clic = fauxClic({ customId: "FAVORIS_PAGE:A:S1:2" });
  await panneau.traiterInteractionPanneau(clic, Favori);
  assert.equal(Favori.documents.length, 25);
  assert.equal(piedDePage(clic.reponses[0]), "Page 2/3 · 25 favoris");
});

test("panneau : un clic en message privé (sans serveur) fonctionne, et le nom du serveur vient du client", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 12));
  const clic = fauxClic({
    customId: "FAVORIS_PAGE:A:S1:2",
    serveur: null,
    client: { guilds: { cache: new Map([["S1", { name: "Serveur test" }]]) } },
  });
  assert.equal(await panneau.traiterInteractionPanneau(clic, Favori), true);
  assert.equal(clic.reponses[0].type, "update");
  assert.equal(piedDePage(clic.reponses[0]), "Page 2/2 · 12 favoris");
  assert.match(clic.reponses[0].embeds[0].toJSON().title, /Serveur test/);
});

test("panneau : un ancien panneau (identifiants sans serveur) est refusé, sans rien retirer", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 3));
  const retrait = fauxClic({ customId: "FAVORIS_RETIRER:A:1", valeurs: ["cle-A-0"] });
  assert.equal(await panneau.traiterInteractionPanneau(retrait, Favori), true);
  assert.match(retrait.reponses[0].content, /plus valable/);
  assert.equal(retrait.reponses[0].flags, MessageFlags.Ephemeral);
  const page = fauxClic({ customId: "FAVORIS_PAGE:A:2" });
  await panneau.traiterInteractionPanneau(page, Favori);
  assert.match(page.reponses[0].content, /plus valable/);
  assert.equal(Favori.documents.length, 3);
});

test("panneau : « Tout retirer » demande confirmation, puis ne supprime que les favoris de ce serveur", async () => {
  const Favori = fauxFavoriPanneau([...favorisDe("A", 3, "S1"), ...favorisDe("A", 2, "S2"), ...favorisDe("B", 1, "S1")]);
  const demande = fauxClic({ customId: "FAVORIS_TOUT:A:S1", serveur: "S1" });
  await panneau.traiterInteractionPanneau(demande, Favori);
  assert.equal(Favori.documents.length, 6, "rien n'est retiré avant la confirmation");
  const boutons = lignesJson(demande.reponses[0]).flatMap((ligne) => ligne.components.map((bouton) => bouton.custom_id));
  assert.deepStrictEqual(boutons, ["FAVORIS_TOUT_OK:A:S1", "FAVORIS_PAGE:A:S1:1"]);
  const confirmation = fauxClic({ customId: "FAVORIS_TOUT_OK:A:S1", serveur: "S1" });
  await panneau.traiterInteractionPanneau(confirmation, Favori);
  assert.deepStrictEqual(Favori.documents.map((d) => `${d.serverId}/${d.userId}`).sort(), ["S1/B", "S2/A", "S2/A"]);
  assert.match(confirmation.reponses[0].embeds[0].toJSON().description, /encore aucun favori/);
});

test("panneau : « Fermer » supprime le message du panneau et ne touche à rien", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 2));
  const clic = fauxClic({ customId: "FAVORIS_FERMER:A:S1" });
  await panneau.traiterInteractionPanneau(clic, Favori);
  assert.equal(clic.message.supprime, true);
  assert.equal(Favori.documents.length, 2);
});

test("un bouton qui n'est pas celui d'un panneau de favoris est laissé aux autres traitements", async () => {
  const clic = fauxClic({ customId: "PLAY_PAUSE_TOGGLE" });
  assert.equal(await panneau.traiterInteractionPanneau(clic, fauxFavoriPanneau([])), false);
  assert.equal(clic.reponses.length, 0);
});

test("-playlist setting : le panneau est envoyé à son auteur, avec ses seuls favoris, le nom du serveur et ses boutons", async () => {
  const Favori = fauxFavoriPanneau([...favorisDe("A", 2), ...favorisDe("B", 4)]);
  const envois = [];
  await panneau.ouvrirPanneauFavoris({ send: async (contenu) => envois.push(contenu) }, Favori, "S1", "A", "Serveur test");
  assert.equal(envois.length, 1);
  assert.equal(piedDePage(envois[0]), "Page 1/1 · 2 favoris");
  assert.match(envois[0].embeds[0].toJSON().title, /Serveur test/);
  assert.ok(
    lignesJson(envois[0]).every((ligne) => ligne.components.every((bouton) => bouton.custom_id.split(":")[2] === "S1")),
    "chaque bouton porte l'identifiant du serveur"
  );
});

test("-playlist setting : si le message privé ne part pas, l'erreur remonte à l'appelant", async () => {
  const Favori = fauxFavoriPanneau(favorisDe("A", 1));
  await assert.rejects(
    () => panneau.ouvrirPanneauFavoris({ send: async () => { throw new Error("Cannot send messages to this user"); } }, Favori, "S1", "A"),
    /Cannot send messages/
  );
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
