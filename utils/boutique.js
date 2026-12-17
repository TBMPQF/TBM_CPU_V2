"use strict";
// Boutique des membres : vitrine (menu déroulant), achat avec débit atomique, effets et expiration des rôles temporaires.
const { journaliserErreur } = require("./erreurs");
const { ActionRowBuilder, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } = require("discord.js");
const Boutique = require("../models/boutique");
const User = require("../models/experience");
const bingo = require("../bingoFunctions");
const { journaliserAchat } = require("./journalBoutique");
const { falconixActifServeur } = require("./falconixServeur");
const { enGras } = require("./typographie");
const {
  HEURE_MS,
  TITRE_PAR_DEFAUT,
  catalogueParDefaut,
  etatPour,
  exigeRole,
  formaterDuree,
  formaterFalconix,
  libelleType,
  prixActuel,
  promoActive,
} = require("./boutiqueCatalogue");

const COULEUR = "#c9a227";
const BOUTON_OUVRIR = "BOUTIQUE_OUVRIR"; // bouton « Boutique » sous la carte /rank
const CHOIX_ACHAT = "BOUTIQUE_ACHAT"; // menu déroulant de la vitrine
const MESSAGE_BOUTIQUE_FERMEE = "La boutique est fermée : les Falconix sont désactivés sur ce serveur.";

const unix = (date) => Math.floor(new Date(date).getTime() / 1000);
const tronquer = (texte, max) => (texte.length > max ? `${texte.slice(0, max - 1)}…` : texte);

// Boutique du serveur. Sans configuration, le catalogue par défaut est utilisé sans rien enregistrer.
async function chargerBoutique(serverID) {
  const enregistree = await Boutique.findOne({ serverID }).lean();
  if (enregistree) {
    return {
      ...enregistree,
      titre: enregistree.titre || TITRE_PAR_DEFAUT,
      imageURL: enregistree.imageURL || null,
      articles: enregistree.articles ?? [],
      personnalisee: true,
    };
  }
  return { serverID, titre: TITRE_PAR_DEFAUT, imageURL: null, articles: catalogueParDefaut(), personnalisee: false };
}

function statutAffiche(article, etat, jetons, maintenant) {
  switch (etat.statut) {
    case "disponible": {
      const suffixe = article.type === "jeton_rattrapage" && jetons > 0 ? ` · tu en as ${jetons}` : "";
      const reste = Number.isInteger(article.stock) ? ` · plus que ${article.stock}` : "";
      if (!promoActive(article, maintenant)) return `**${formaterFalconix(article.prix)} Falconix**${reste}${suffixe}`;
      const prixPromo = `**${formaterFalconix(prixActuel(article, maintenant))} Falconix** ~~${formaterFalconix(article.prix)}~~`;
      return `${prixPromo} · −${article.promoPourcentage} % jusqu'à <t:${unix(article.promoFinLe)}:R>${reste}${suffixe}`;
    }
    case "possede":
      return "✅ déjà possédé";
    case "actif":
      return `⏳ actif, fin <t:${unix(etat.expireLe)}:R>`;
    case "epuise":
      return "🚫 épuisé";
    default:
      return "🔒 indisponible pour le moment";
  }
}

// Vitrine personnelle : chaque membre voit son solde et seulement les articles qu'il peut encore acheter.
function construireVitrine({ boutique, profil, guild, maintenant = new Date() }) {
  const solde = Number(profil?.falconix) || 0;
  const jetons = Number(profil?.jetonsRattrapage) || 0;
  const lignes = [];
  const choix = [];

  for (const article of boutique.articles) {
    const etat = etatPour(article, profil, maintenant);
    if (etat.statut === "inactif") continue; // un article en pause n'est pas montré aux membres
    const nom = `${article.emoji ? `${article.emoji} ` : ""}${article.nom}`;
    lignes.push(`**${nom}** — ${statutAffiche(article, etat, jetons, maintenant)}\n↳ ${article.description || libelleType(article.type)}`);
    if (etat.disponible) {
      choix.push({
        label: tronquer(nom, 100),
        description: tronquer(`${formaterFalconix(prixActuel(article, maintenant))} Falconix · ${libelleType(article.type)}`, 100),
        value: article.articleID,
      });
    }
  }

  const soldeTexte =
    `💰 **Ton solde** : ${formaterFalconix(solde)} Falconix` +
    (jetons > 0 ? ` · 🎟️ ${jetons} jeton${jetons > 1 ? "s" : ""} de rattrapage` : "");
  const corps = lignes.length ? lignes.join("\n\n") : "*Rien à acheter pour le moment. Reviens plus tard, pilote.*";

  const embed = new EmbedBuilder()
    .setTitle(`🛒 ${enGras(boutique.titre || TITRE_PAR_DEFAUT)}`)
    .setDescription(tronquer(`${soldeTexte}\n\n${corps}`, 4000))
    .setColor(COULEUR);
  const icone = guild?.iconURL?.({ size: 128 });
  if (icone) embed.setThumbnail(icone);
  if (boutique.imageURL) embed.setImage(boutique.imageURL);

  const composants = choix.length
    ? [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(CHOIX_ACHAT)
            .setPlaceholder("Choisis un article à acheter")
            .addOptions(choix.slice(0, 25))
        ),
      ]
    : [];
  return { embeds: [embed], components: composants };
}

async function ouvrirBoutique(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const serverID = interaction.guild.id;
  const [boutique, profil] = await Promise.all([
    chargerBoutique(serverID),
    User.findOne({ userID: interaction.user.id, serverID }),
  ]);
  if (!profil) {
    return interaction.editReply({
      content: "Envoie quelques messages sur le serveur d'abord : la boutique s'ouvre une fois ton profil créé.",
    });
  }
  return interaction.editReply(construireVitrine({ boutique, profil, guild: interaction.guild }));
}

function messageRefus(etat) {
  switch (etat.statut) {
    case "inactif":
      return "Cet article n'est plus disponible.";
    case "non_configure":
      return "Cet article n'est pas encore configuré par les administrateurs.";
    case "possede":
      return "Tu possèdes déjà cet article.";
    case "epuise":
      return "Cet article est épuisé.";
    case "actif":
      return `Cet article est déjà actif pour toi (fin <t:${unix(etat.expireLe)}:R>).`;
    default:
      return "Cet article ne peut pas être acheté pour le moment.";
  }
}

// Donne le rôle au membre. Une erreur (rôle introuvable, bot trop bas dans la hiérarchie) annule l'achat.
async function ajouterRole(guild, membreID, roleID) {
  const role = guild.roles.cache.get(roleID) ?? (await guild.roles.fetch(roleID).catch(() => null));
  if (!role) throw new Error(`rôle ${roleID} introuvable sur le serveur`);
  const membre = await guild.members.fetch(membreID);
  await membre.roles.add(role);
  return role;
}

// Condition d'achat, vérifiée dans la même opération que le débit : le membre ne doit pas déjà posséder l'article
// (ou l'avoir encore actif). Ainsi, deux achats simultanés du même article ne sont pas facturés deux fois.
function conditionAchat(article, maintenant) {
  switch (article.type) {
    case "role_permanent":
      return { achats: { $not: { $elemMatch: { articleID: article.articleID } } } };
    case "role_temporaire":
      return { achats: { $not: { $elemMatch: { articleID: article.articleID, expireLe: { $gt: maintenant } } } } };
    case "boost_xp":
      return { boostXpJusqua: { $not: { $gt: maintenant } } };
    default:
      return {}; // articles qu'on peut acheter plusieurs fois
  }
}

// Fin de l'effet d'un achat à durée (rôle temporaire, boost), sinon null.
function expiration(article, maintenant) {
  return article.type === "role_temporaire" || article.type === "boost_xp"
    ? new Date(maintenant.getTime() + article.dureeHeures * HEURE_MS)
    : null;
}

// Ce que l'achat écrit dans le profil, en une seule opération avec le débit.
function miseAJourAchat(article, { achatLe, expireLe, prix }) {
  const maj = { $inc: { falconix: -prix } };
  switch (article.type) {
    case "role_permanent":
      maj.$push = { achats: { articleID: article.articleID, achatLe, roleID: article.roleID } };
      break;
    case "role_temporaire":
      maj.$push = { achats: { articleID: article.articleID, achatLe, expireLe, roleID: article.roleID } };
      break;
    case "boost_xp":
      maj.$set = { boostXpJusqua: expireLe, boostXpMultiplicateur: article.valeur || 2 };
      break;
    case "jeton_rattrapage":
      maj.$inc.jetonsRattrapage = article.valeur || 1;
      break;
    default:
      // Coffre : rien à écrire dans le profil avant le crédit d'XP.
  }
  return maj;
}

// Effet de l'achat hors du profil : rôle à attribuer, XP du coffre. Une erreur ici annule l'achat (voir annulerAchat).
// Renvoie le message de confirmation pour le membre.
async function appliquerEffet({ article, guild, membreID, bot, expireLe }) {
  switch (article.type) {
    case "role_permanent": {
      const role = await ajouterRole(guild, membreID, article.roleID);
      return `Rôle **${role.name}** débloqué à vie !`;
    }
    case "role_temporaire": {
      const role = await ajouterRole(guild, membreID, article.roleID);
      return `Rôle **${role.name}** actif pendant ${formaterDuree(article.dureeHeures)}, fin <t:${unix(expireLe)}:R>.`;
    }
    case "boost_xp":
      return `Ton XP est multipliée par **${article.valeur || 2}** jusqu'à <t:${unix(expireLe)}:f>.`;
    case "jeton_rattrapage": {
      const jetons = article.valeur || 1;
      return `Tu reçois **${jetons}** jeton${jetons > 1 ? "s" : ""} de rattrapage 🎟️ : utilise-le pour rattraper un Daily manqué sans Falconix.`;
    }
    case "coffre": {
      const gain = 1 + Math.floor(Math.random() * (article.valeur || 300));
      const credite = await bingo.ajouterXPUtilisateur(membreID, guild.id, gain, bot);
      if (!credite) throw new Error("XP du coffre non créditée");
      return `🎁 Le coffre contenait **${gain} XP** !`;
    }
    default:
      throw new Error(`type d'article inconnu : ${article.type}`);
  }
}

// Remet un exemplaire en stock quand un achat déjà réservé est refusé ou annulé.
async function restituerStock(article, serverID) {
  if (!Number.isInteger(article.stock)) return;
  await Boutique.updateOne(
    { serverID, articles: { $elemMatch: { articleID: article.articleID } } },
    { $inc: { "articles.$.stock": 1 } }
  ).catch(journaliserErreur("boutique : restitution du stock"));
}

// Remboursement d'un achat dont l'effet a échoué : Falconix rendus, achat retiré du profil.
async function annulerAchat({ article, membreID, serverID, achatLe, prix }) {
  const maj = { $inc: { falconix: prix } };
  if (article.type === "role_permanent" || article.type === "role_temporaire") {
    maj.$pull = { achats: { articleID: article.articleID, achatLe } };
  }
  await User.updateOne({ userID: membreID, serverID }, maj);
}

async function acheter(interaction, bot) {
  await interaction.deferUpdate();
  const serverID = interaction.guild.id;
  const membreID = interaction.user.id;
  const boutique = await chargerBoutique(serverID);

  // Après chaque tentative, la vitrine est redessinée avec le solde à jour ; le résultat part en message éphémère.
  const repondre = async (message) => {
    const profilActuel = await User.findOne({ userID: membreID, serverID });
    await interaction.editReply(construireVitrine({ boutique, profil: profilActuel, guild: interaction.guild }));
    if (message) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
  };

  const article = boutique.articles.find((a) => a.articleID === interaction.values[0]);
  if (!article) return repondre("Cet article n'est plus disponible.");

  const profil = await User.findOne({ userID: membreID, serverID });
  if (!profil) return repondre("Envoie quelques messages sur le serveur d'abord : ton profil n'existe pas encore.");

  const maintenant = new Date();
  const etat = etatPour(article, profil, maintenant);
  if (!etat.disponible) return repondre(messageRefus(etat));

  // Prix payé : celui de la promotion si elle est en cours à cet instant.
  const prix = prixActuel(article, maintenant);
  const solde = Number(profil.falconix) || 0;
  if (solde < prix) {
    return repondre(`Il te manque **${formaterFalconix(prix - solde)} Falconix** pour cet article.`);
  }

  // Stock limité : un exemplaire est réservé d'abord, en une seule opération qui échoue si le stock est vide.
  // Tout refus ou échec après cette étape le rend (restituerStock).
  if (Number.isInteger(article.stock)) {
    const reserve = await Boutique.updateOne(
      { serverID, articles: { $elemMatch: { articleID: article.articleID, stock: { $gt: 0 } } } },
      { $inc: { "articles.$.stock": -1 } }
    );
    if (reserve.modifiedCount !== 1) return repondre("Cet article vient de se vendre : il est épuisé.");
  }

  // Débit, possession et écriture de l'achat dans une seule opération : le solde ne passe jamais sous zéro, et
  // deux achats simultanés du même article ne sont pas facturés deux fois.
  const expireLe = expiration(article, maintenant);
  const debite = await User.findOneAndUpdate(
    { userID: membreID, serverID, falconix: { $gte: prix }, ...conditionAchat(article, maintenant) },
    miseAJourAchat(article, { achatLe: maintenant, expireLe, prix }),
    { returnDocument: 'after' }
  );
  if (!debite) {
    await restituerStock(article, serverID);
    // Le solde ou la possession a changé depuis la lecture : on dit pourquoi.
    const actuel = await User.findOne({ userID: membreID, serverID });
    const etatActuel = etatPour(article, actuel, new Date());
    return repondre(etatActuel.disponible ? "Ton solde a changé entre-temps : réessaie." : messageRefus(etatActuel));
  }

  try {
    const bilan = await appliquerEffet({ article, guild: interaction.guild, membreID, bot, expireLe });
    // Journal du fil « boutique » : il part sans attendre la réponse au membre, et ne peut ni la retarder ni annuler l'achat.
    journaliserAchat({
      guild: interaction.guild,
      membre: interaction.user,
      article: { ...article, prix },
      profil: debite,
      soldeAvant: (Number(debite.falconix) || 0) + prix,
      bilan,
    });
    return repondre(bilan);
  } catch (erreur) {
    await annulerAchat({ article, membreID, serverID, achatLe: maintenant, prix });
    await restituerStock(article, serverID);
    console.error(`[BOUTIQUE] Achat annulé (« ${article.nom} », serveur ${serverID}) :`, erreur);
    const indice = exigeRole(article.type) ? " Vérifie que le bot peut attribuer ce rôle : son rôle doit être au-dessus." : "";
    return repondre(`L'achat n'a pas pu être appliqué, tes Falconix t'ont été rendus.${indice}`);
  }
}

// Planificateur (toutes les 10 minutes) : retire les rôles temporaires arrivés à échéance.
async function expirerEffetsBoutique(bot, maintenant = Date.now()) {
  const limite = new Date(maintenant);
  const profils = await User.find({ achats: { $elemMatch: { expireLe: { $lte: limite } } } }).lean();

  for (const profil of profils) {
    const expires = profil.achats.filter((a) => a.expireLe && new Date(a.expireLe) <= limite);
    for (const achat of expires) {
      try {
        await User.updateOne({ _id: profil._id }, { $pull: { achats: { _id: achat._id } } });

        // Le rôle reste en place si un autre achat encore valable l'attribue.
        const encoreAttribue = profil.achats.some(
          (a) =>
            String(a._id) !== String(achat._id) &&
            a.roleID === achat.roleID &&
            (!a.expireLe || new Date(a.expireLe) > limite)
        );
        if (!achat.roleID || encoreAttribue) continue;

        const guild = bot.guilds.cache.get(profil.serverID);
        const membre = await guild?.members.fetch(profil.userID).catch(() => null);
        await membre?.roles.remove(achat.roleID).catch(journaliserErreur("boutique : retrait du rôle d'un achat expiré"));
      } catch (erreur) {
        console.error(`[BOUTIQUE] Expiration impossible pour ${profil.userID} (serveur ${profil.serverID}) :`, erreur);
      }
    }
  }
}

// Interactions des membres : bouton « Boutique » de /rank et menu d'achat. Les réglages admin passent par utils/boutiqueAdmin.js.
async function gererBoutique(interaction, bot) {
  if (!interaction.guild) return;
  const ouverture = interaction.isButton() && interaction.customId === BOUTON_OUVRIR;
  const achat = interaction.isStringSelectMenu() && interaction.customId === CHOIX_ACHAT;
  if (!ouverture && !achat) return undefined;
  // Falconix coupés sur ce serveur (/setconfig) : la boutique est fermée, même depuis une carte /rank déjà affichée.
  if (!(await falconixActifServeur(interaction.guild.id))) {
    return interaction.reply({ content: MESSAGE_BOUTIQUE_FERMEE, flags: MessageFlags.Ephemeral });
  }
  return ouverture ? ouvrirBoutique(interaction) : acheter(interaction, bot);
}

module.exports = {
  BOUTON_OUVRIR,
  chargerBoutique,
  construireVitrine,
  expirerEffetsBoutique,
  gererBoutique,
};
