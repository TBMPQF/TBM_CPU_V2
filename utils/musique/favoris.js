// Favoris de musique (bouton ❤️) et commande « -playlist » : fonctions sans état et bascule du favori.
// Le modèle de base est reçu en paramètre : ce module ne se connecte à rien, les tests le remplacent.
const { songKeyOf } = require("./titres");

// Ce qui est gardé d'une musique mise en favori : de quoi la relancer sans refaire la recherche.
function versFavori(chanson) {
  return {
    songKey: songKeyOf(chanson),
    songId: chanson.id ?? null,
    title: chanson.name || chanson.title || "Musique sans titre",
    url: chanson.url,
    duration: chanson.duration ?? null,
    thumbnail: chanson.thumbnail ?? null,
    uploader: chanson.uploader?.name ?? null,
  };
}

// Forme des informations yt-dlp : c'est ce que lit creerChanson (utils/distube.js) pour recréer la musique.
function versInfoFavori(favori) {
  return {
    id: favori.songId,
    title: favori.title,
    webpage_url: favori.url,
    duration: favori.duration,
    thumbnail: favori.thumbnail,
    uploader: favori.uploader,
  };
}

// Mélange de Fisher-Yates : chaque ordre est aussi probable. La liste d'origine n'est pas modifiée.
function melangerListe(liste, aleatoire = Math.random) {
  const melangee = [...liste];
  for (let i = melangee.length - 1; i > 0; i--) {
    const j = Math.floor(aleatoire() * (i + 1));
    [melangee[i], melangee[j]] = [melangee[j], melangee[i]];
  }
  return melangee;
}

// « -playlist » → { melange: false } ; « -playlist melange » ou « shuffle » → { melange: true } ;
// « -playlist setting » → { reglages: true } (le panneau de gestion) ; une autre option → { invalide: true } ;
// tout autre message → null (c'est une recherche).
function lireCommandePlaylist(texte) {
  const correspondance = /^-playlist(?:\s+(.*))?$/i.exec(String(texte).trim());
  if (!correspondance) return null;
  const option = (correspondance[1] ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (option === "") return { melange: false };
  if (option === "melange" || option === "shuffle") return { melange: true };
  if (option === "setting") return { reglages: true };
  return { invalide: true };
}

// Bascule le favori d'une personne pour une musique sur un serveur : renvoie « ajoute » ou « retire ».
// L'index unique (serveur, personne, musique) interdit un doublon : un double clic n'en crée pas deux.
async function basculerFavori(Favori, serveurId, utilisateurId, chanson) {
  const filtre = { serverId: serveurId, userId: utilisateurId, songKey: songKeyOf(chanson) };
  if (await Favori.findOneAndDelete(filtre)) return "retire";
  try {
    await Favori.create({ ...filtre, ...versFavori(chanson), addedAt: new Date() });
    return "ajoute";
  } catch (erreur) {
    // Code 11000 : un clic simultané vient d'ajouter cette musique.
    if (erreur?.code === 11000) return "ajoute";
    throw erreur;
  }
}

module.exports = { versFavori, versInfoFavori, melangerListe, lireCommandePlaylist, basculerFavori };
