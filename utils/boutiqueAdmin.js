"use strict";
// Boutique dans /setconfig : ajout, modification, pause, suppression, titre et image.
// Chaque écran remplace le panneau (interaction.update). Les formulaires répondent en éphémère avec le panneau à jour.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionsBitField,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const Boutique = require("../models/boutique");
const { buildBaseSelectMenuRow } = require("./menuSetconfig");
const { ligneStatut } = require("./ecranSetconfig");
const { chargerBoutique } = require("./boutique");
const {
  HEURE_MS,
  LIMITES,
  LIBELLE_REGLAGE,
  TITRE_PAR_DEFAUT,
  TYPES,
  TYPES_ARTICLE,
  catalogueParDefaut,
  exigeRole,
  formaterFalconix,
  formaterSaisieFalconix,
  libelleType,
  promoActive,
  validerArticle,
  validerStockPromo,
} = require("./boutiqueCatalogue");

const COULEUR = "#c9a227";
const ACTIONS = {
  BOUTIQUE_ADMIN_PROMO: "promo",
  BOUTIQUE_ADMIN_MODIFIER: "modifier",
  BOUTIQUE_ADMIN_ACTIVER: "activer",
  BOUTIQUE_ADMIN_SUPPRIMER: "supprimer",
};
const TITRES_ACTION = {
  promo: "🏷️ Stock et promotion",
  modifier: "✏️ Modifier un article",
  activer: "⏯️ Activer ou mettre en pause",
  supprimer: "🗑️ Supprimer un article",
};

const tronquer = (texte, max) => (texte.length > max ? `${texte.slice(0, max - 1)}…` : texte);

// Le document n'existe qu'à la première modification : il reçoit alors le catalogue par défaut.
async function chargerBoutiqueModifiable(serverID) {
  const existante = await Boutique.findOne({ serverID });
  if (existante) return existante;
  try {
    return await Boutique.create({ serverID, articles: catalogueParDefaut() });
  } catch (erreur) {
    // Une création simultanée a pu passer avant nous : on relit le document.
    const relue = await Boutique.findOne({ serverID });
    if (relue) return relue;
    throw erreur;
  }
}

// Panneau principal de la boutique, affiché par /setconfig.
function vuePanneauBoutique(boutique, { note = null } = {}) {
  const articles = boutique.articles ?? [];
  const lignes = articles.map((a) => {
    const role = exigeRole(a.type) ? (a.roleID ? ` · <@&${a.roleID}>` : " · ⚠️ rôle à choisir") : "";
    const emoji = a.emoji ? `${a.emoji} ` : "";
    const stock = Number.isInteger(a.stock) ? ` · stock ${a.stock}` : "";
    const promo = promoActive(a) ? ` · 🏷️ −${a.promoPourcentage} %` : "";
    return `${a.actif ? "🟢" : "⏸️"} ${emoji}**${a.nom}** — ${formaterFalconix(a.prix)} Falconix · ${libelleType(a.type)}${role}${stock}${promo}`;
  });
  const avis =
    note ??
    (boutique.personnalisee === false
      ? "ℹ️ *Catalogue par défaut affiché : la première modification l'enregistre pour ce serveur.*"
      : null);

  const texte = [
    "🛒丨**𝐆ère la boutique : articles, prix, rôles et visuel.**",
    "",
    "- **𝐀jouter / modifier** : type, prix, description, rôle et réglage.",
    "- **𝐀ctiver / pause** : un article en pause n'apparaît plus pour les membres.",
    "- **𝐓itre / image** : l'en-tête et la photo de la boutique.",
    "- **𝐒tock / promo** : quantité limitée et réduction pour une durée donnée.",
    "",
    ligneStatut("📌", "𝐓itre", boutique.titre || TITRE_PAR_DEFAUT),
    ligneStatut("🖼️", "𝐈mage", boutique.imageURL ? "définie" : "non définie"),
    `📦 **𝐀rticles** : \`${articles.length} sur ${LIMITES.articles}\``,
    ...(avis ? ["", avis] : []),
    "",
    lignes.length ? lignes.join("\n") : "*Aucun article pour le moment.*",
  ].join("\n");

  const embed = new EmbedBuilder()
    .setTitle("`丨𝐂onfiguration de la 𝐁outique丨`")
    .setDescription(tronquer(texte, 4000))
    .setColor(COULEUR);

  const pleine = articles.length >= LIMITES.articles;
  const vide = articles.length === 0;
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_AJOUTER").setLabel("𝐀jouter").setEmoji("➕").setStyle(ButtonStyle.Success).setDisabled(pleine),
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_MODIFIER").setLabel("𝐌odifier").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(vide),
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_ACTIVER").setLabel("𝐀ctiver / pause").setEmoji("⏯️").setStyle(ButtonStyle.Secondary).setDisabled(vide),
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_SUPPRIMER").setLabel("𝐒upprimer").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(vide)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_PROMO").setLabel("𝐒tock / promo").setEmoji("🏷️").setStyle(ButtonStyle.Secondary).setDisabled(vide),
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_TITRE").setLabel("𝐓itre").setEmoji("🏷️").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_IMAGE").setLabel("𝐈mage").setEmoji("🖼️").setStyle(ButtonStyle.Secondary)
      ),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// Écran intermédiaire : un texte, des menus, et un bouton « Retour » vers le panneau.
function vueSimple(titre, texte, rangees) {
  const retour = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("BOUTIQUE_ADMIN_RETOUR").setLabel("𝐑etour").setEmoji("↩️").setStyle(ButtonStyle.Secondary)
  );
  return {
    embeds: [new EmbedBuilder().setTitle(titre).setDescription(texte).setColor(COULEUR)],
    components: [...rangees, retour],
  };
}

function vueChoixType() {
  const menu = new StringSelectMenuBuilder()
    .setCustomId("BOUTIQUE_ADMIN_TYPE")
    .setPlaceholder("Type d'article")
    .addOptions(TYPES_ARTICLE.map((type) => ({ label: TYPES[type].libelle, description: TYPES[type].description, value: type })));
  return vueSimple("➕ Nouvel article", "Quel type d'article veux-tu ajouter ?", [new ActionRowBuilder().addComponents(menu)]);
}

function vueChoixArticle(boutique, action) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`BOUTIQUE_ADMIN_CHOIX|${action}`)
    .setPlaceholder("Choisis un article")
    .addOptions(
      boutique.articles.slice(0, LIMITES.articles).map((a) => ({
        label: tronquer(`${a.emoji ? `${a.emoji} ` : ""}${a.nom}`, 100),
        description: tronquer(`${formaterFalconix(a.prix)} Falconix · ${libelleType(a.type)}${a.actif ? "" : " · en pause"}`, 100),
        value: a.articleID,
      }))
    );
  return vueSimple(TITRES_ACTION[action], "Sélectionne l'article concerné.", [new ActionRowBuilder().addComponents(menu)]);
}

function vueChoixRole(customId, titre, texte) {
  const menu = new RoleSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder("Choisis le rôle")
    .setMinValues(1)
    .setMaxValues(1);
  return vueSimple(titre, texte, [new ActionRowBuilder().addComponents(menu)]);
}

// Champ de formulaire ; la valeur pré-remplie permet de modifier sans tout ressaisir.
function champ(id, label, valeur, { max, requis = false, style = TextInputStyle.Short } = {}) {
  const saisie = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(requis);
  if (valeur !== undefined && valeur !== null && valeur !== "") saisie.setValue(String(valeur));
  return new ActionRowBuilder().addComponents(saisie);
}

function modaleArticle(customId, titre, { nom, prix, emoji, description, reglage, valeurReglage }) {
  const rangees = [
    champ("nom", "Nom de l'article", nom, { max: LIMITES.nom, requis: true }),
    champ("prix", "Prix en Falconix (ex : 0,8)", prix, { max: 8, requis: true }),
    champ("emoji", "Emoji (facultatif)", emoji, { max: LIMITES.emoji }),
    champ("description", "Description (facultatif)", description, { max: LIMITES.description, style: TextInputStyle.Paragraph }),
  ];
  if (reglage) rangees.push(champ("reglage", LIBELLE_REGLAGE[reglage], valeurReglage, { max: 6, requis: true }));
  return new ModalBuilder().setCustomId(customId).setTitle(tronquer(titre, 45)).addComponents(...rangees);
}

function modaleAjout(type, roleID) {
  const def = TYPES[type];
  const d = def.defaut;
  return modaleArticle(`BOUTIQUE_ADMIN_MODAL_AJOUT|${type}|${roleID ?? "-"}`, `Nouvel article · ${def.libelle}`, {
    nom: d.nom,
    prix: formaterSaisieFalconix(d.prix),
    emoji: d.emoji,
    description: d.description,
    reglage: def.reglage,
    valeurReglage: def.reglage === "duree" ? d.dureeHeures : d.valeur,
  });
}

function modaleEdition(article, roleID) {
  const def = TYPES[article.type];
  return modaleArticle(`BOUTIQUE_ADMIN_MODAL_EDIT|${article.articleID}|${roleID ?? "-"}`, `Modifier · ${article.nom}`, {
    nom: article.nom,
    prix: formaterSaisieFalconix(article.prix),
    emoji: article.emoji,
    description: article.description,
    reglage: def.reglage,
    valeurReglage: def.reglage === "duree" ? article.dureeHeures : article.valeur,
  });
}

// Stock (vide = illimité) et promotion (vide = aucune). Une promotion en cours pré-remplit son pourcentage et son temps
// restant, arrondi à l'heure supérieure : la réenregistrer sans rien changer repousse donc sa fin, dès la validation.
function modaleStock(article) {
  const enCours = promoActive(article);
  const heuresRestantes = enCours ? Math.max(1, Math.ceil((new Date(article.promoFinLe) - Date.now()) / HEURE_MS)) : "";
  return new ModalBuilder()
    .setCustomId(`BOUTIQUE_ADMIN_MODAL_STOCK|${article.articleID}`)
    .setTitle(tronquer(`Stock · ${article.nom}`, 45))
    .addComponents(
      champ("stock", "Stock disponible (vide = illimité)", article.stock ?? "", { max: 5 }),
      champ("pourcentage", "Réduction en % (vide = aucune)", enCours ? article.promoPourcentage : "", { max: 2 }),
      champ("duree", "Durée de la promo en heures (vide = aucune)", heuresRestantes, { max: 4 })
    );
}

function modaleTitre(boutique) {
  return new ModalBuilder()
    .setCustomId("BOUTIQUE_ADMIN_MODAL_TITRE")
    .setTitle("Titre de la boutique")
    .addComponents(champ("titre", "Titre affiché en haut de la boutique", boutique.titre || TITRE_PAR_DEFAUT, { max: 100, requis: true }));
}

function modaleImage(boutique) {
  return new ModalBuilder()
    .setCustomId("BOUTIQUE_ADMIN_MODAL_IMAGE")
    .setTitle("Image de la boutique")
    .addComponents(champ("image", "Adresse https de l'image (vide = retirer)", boutique.imageURL ?? "", { max: LIMITES.imageURL }));
}

// Le rôle doit exister, ne pas être géré par une intégration, et être sous le rôle du bot.
function roleAttribuable(guild, role, moi) {
  return Boolean(moi) && !role.managed && role.id !== guild.id && role.position < moi.roles.highest.position;
}

async function moiDansServeur(interaction) {
  return interaction.guild.members.me ?? (await interaction.guild.members.fetch(interaction.client.user.id).catch(() => null));
}

async function traiterChoix(interaction, action, articleID) {
  const serverID = interaction.guild.id;
  const boutique = await chargerBoutique(serverID);
  const article = boutique.articles.find((a) => a.articleID === articleID);
  if (!article) return interaction.update(vuePanneauBoutique(boutique, { note: "Cet article n'existe plus." }));

  if (action === "promo") return interaction.showModal(modaleStock(article));

  if (action === "modifier") {
    if (exigeRole(article.type)) {
      return interaction.update(
        vueChoixRole(`BOUTIQUE_ADMIN_ROLE|modifier|${article.articleID}`, `✏️ ${article.nom}`, "Choisis le rôle que cet article attribue.")
      );
    }
    return interaction.showModal(modaleEdition(article, null));
  }

  // Activer et supprimer écrivent en base : on travaille sur le document enregistré.
  const doc = await chargerBoutiqueModifiable(serverID);
  const cible = doc.articles.find((a) => a.articleID === articleID);
  if (!cible) return interaction.update(vuePanneauBoutique(doc, { note: "Cet article n'existe plus." }));

  if (action === "activer") {
    cible.actif = !cible.actif;
    await doc.save();
    const note = `${cible.actif ? "🟢" : "⏸️"} **${cible.nom}** ${cible.actif ? "est de nouveau en vente." : "est en pause."}`;
    return interaction.update(vuePanneauBoutique(doc, { note }));
  }

  // Retrait ciblé : la liste n'est pas réécrite, donc un achat simultané garde le stock qu'il vient de débiter.
  await Boutique.updateOne({ serverID }, { $pull: { articles: { articleID } } });
  const frais = await chargerBoutique(serverID);
  return interaction.update(vuePanneauBoutique(frais, { note: `🗑️ **${cible.nom}** a été supprimé.` }));
}

async function surBouton(interaction, cle) {
  const serverID = interaction.guild.id;
  const boutique = await chargerBoutique(serverID);

  switch (cle) {
    case "BOUTIQUE_ADMIN_AJOUTER":
      if (boutique.articles.length >= LIMITES.articles) {
        return interaction.update(vuePanneauBoutique(boutique, { note: `La boutique est pleine (${LIMITES.articles} articles maximum).` }));
      }
      return interaction.update(vueChoixType());
    case "BOUTIQUE_ADMIN_MODIFIER":
    case "BOUTIQUE_ADMIN_PROMO":
    case "BOUTIQUE_ADMIN_ACTIVER":
    case "BOUTIQUE_ADMIN_SUPPRIMER":
      if (boutique.articles.length === 0) {
        return interaction.update(vuePanneauBoutique(boutique, { note: "Aucun article pour le moment." }));
      }
      return interaction.update(vueChoixArticle(boutique, ACTIONS[cle]));
    case "BOUTIQUE_ADMIN_RETOUR":
      return interaction.update(vuePanneauBoutique(boutique));
    case "BOUTIQUE_ADMIN_TITRE":
      return interaction.showModal(modaleTitre(boutique));
    case "BOUTIQUE_ADMIN_IMAGE":
      return interaction.showModal(modaleImage(boutique));
    default:
      return undefined;
  }
}

async function surSelection(interaction, cle, args) {
  const valeur = interaction.values[0];
  if (cle === "BOUTIQUE_ADMIN_TYPE") {
    if (exigeRole(valeur)) {
      return interaction.update(
        vueChoixRole(`BOUTIQUE_ADMIN_ROLE|ajout|${valeur}`, `➕ ${TYPES[valeur].libelle}`, "Choisis le rôle que cet article attribue.")
      );
    }
    return interaction.showModal(modaleAjout(valeur, null));
  }
  if (cle === "BOUTIQUE_ADMIN_CHOIX") return traiterChoix(interaction, args[0], valeur);
  return undefined;
}

async function surRole(interaction, cle, args) {
  if (cle !== "BOUTIQUE_ADMIN_ROLE") return undefined;
  const [mode, cible] = args;
  const roleID = interaction.values[0];
  const role =
    interaction.guild.roles.cache.get(roleID) ?? (await interaction.guild.roles.fetch(roleID).catch(() => null));
  const moi = await moiDansServeur(interaction);

  if (!role || !roleAttribuable(interaction.guild, role, moi)) {
    return interaction.update(
      vueChoixRole(
        interaction.customId,
        "⚠️ Rôle non utilisable",
        "Le bot ne peut pas attribuer ce rôle : place son rôle au-dessus de celui-ci dans les paramètres du serveur, puis choisis-le à nouveau."
      )
    );
  }

  if (mode === "ajout") return interaction.showModal(modaleAjout(cible, roleID));

  const boutique = await chargerBoutique(interaction.guild.id);
  const article = boutique.articles.find((a) => a.articleID === cible);
  if (!article) return interaction.update(vuePanneauBoutique(boutique, { note: "Cet article n'existe plus." }));
  return interaction.showModal(modaleEdition(article, roleID));
}

// Lit les champs communs d'un formulaire ; le champ « reglage » n'existe que pour certains types.
function lireSaisie(interaction, def) {
  const lire = (id) => interaction.fields.getTextInputValue(id);
  return {
    nom: lire("nom"),
    prix: lire("prix"),
    emoji: lire("emoji"),
    description: lire("description"),
    reglage: def.reglage ? lire("reglage") : undefined,
  };
}

async function surFormulaire(interaction, cle, args) {
  const serverID = interaction.guild.id;
  const refuser = (texte) => interaction.reply({ content: `⚠️ ${texte}`, flags: MessageFlags.Ephemeral });
  const panneau = (message, boutique) =>
    interaction.reply({ content: message, ...vuePanneauBoutique(boutique), flags: MessageFlags.Ephemeral });

  if (cle === "BOUTIQUE_ADMIN_MODAL_AJOUT") {
    const [type, roleID] = args;
    if (!TYPES[type]) return refuser("Type d'article inconnu.");

    const doc = await chargerBoutiqueModifiable(serverID);
    if (doc.articles.length >= LIMITES.articles) {
      return refuser(`La boutique est pleine (${LIMITES.articles} articles maximum).`);
    }
    const { article, erreur } = validerArticle({
      ...lireSaisie(interaction, TYPES[type]),
      type,
      roleID: roleID === "-" ? null : roleID,
    });
    if (erreur) return refuser(erreur);

    doc.articles.push(article);
    await doc.save();
    return panneau(`✅ **${article.nom}** ajouté à la boutique (${formaterFalconix(article.prix)} Falconix).`, doc);
  }

  if (cle === "BOUTIQUE_ADMIN_MODAL_EDIT") {
    const [articleID, roleID] = args;
    const doc = await chargerBoutiqueModifiable(serverID);
    const existant = doc.articles.find((a) => a.articleID === articleID);
    if (!existant) return refuser("Cet article n'existe plus.");

    const { article, erreur } = validerArticle({
      ...lireSaisie(interaction, TYPES[existant.type]),
      articleID,
      type: existant.type,
      roleID: roleID === "-" ? null : roleID,
      actif: existant.actif,
    });
    if (erreur) return refuser(erreur);

    Object.assign(existant, article);
    await doc.save();
    return panneau(`✅ **${article.nom}** mis à jour.`, doc);
  }

  if (cle === "BOUTIQUE_ADMIN_MODAL_STOCK") {
    const [articleID] = args;
    const doc = await chargerBoutiqueModifiable(serverID);
    const existant = doc.articles.find((a) => a.articleID === articleID);
    if (!existant) return refuser("Cet article n'existe plus.");

    const saisie = (id) => interaction.fields.getTextInputValue(id);
    const { stock, promo, erreur } = validerStockPromo({
      stock: saisie("stock"),
      pourcentage: saisie("pourcentage"),
      duree: saisie("duree"),
    });
    if (erreur) return refuser(erreur);

    // Écriture ciblée sur les trois champs de l'article : la liste n'est pas réécrite, un achat simultané garde son débit.
    await Boutique.updateOne(
      { serverID, "articles.articleID": articleID },
      {
        $set: {
          "articles.$.stock": stock,
          "articles.$.promoPourcentage": promo ? promo.pourcentage : null,
          "articles.$.promoFinLe": promo ? new Date(Date.now() + promo.dureeHeures * HEURE_MS) : null,
        },
      }
    );
    const frais = await chargerBoutique(serverID);
    return panneau(`✅ Stock et promotion de **${existant.nom}** mis à jour.`, frais);
  }

  if (cle === "BOUTIQUE_ADMIN_MODAL_TITRE") {
    const doc = await chargerBoutiqueModifiable(serverID);
    doc.titre = interaction.fields.getTextInputValue("titre").trim().slice(0, 100) || TITRE_PAR_DEFAUT;
    await doc.save();
    return panneau("✅ Titre mis à jour.", doc);
  }

  if (cle === "BOUTIQUE_ADMIN_MODAL_IMAGE") {
    const url = interaction.fields.getTextInputValue("image").trim();
    const valide = !url || (/^https:\/\/\S+$/.test(url) && url.length <= LIMITES.imageURL);
    if (!valide) return refuser("L'image doit être une adresse https (ou vide pour la retirer).");

    const doc = await chargerBoutiqueModifiable(serverID);
    doc.imageURL = url || null;
    await doc.save();
    return panneau(url ? "✅ Image mise à jour." : "✅ Image retirée.", doc);
  }

  return undefined;
}

// Point d'entrée : toutes les interactions dont l'identifiant commence par BOUTIQUE_ADMIN_.
async function gererBoutiqueAdmin(interaction) {
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator)) {
    return interaction.reply({ content: "Cette partie est réservée aux administrateurs.", flags: MessageFlags.Ephemeral });
  }

  const [cle, ...args] = interaction.customId.split("|");
  if (interaction.isButton()) return surBouton(interaction, cle);
  if (interaction.isStringSelectMenu()) return surSelection(interaction, cle, args);
  if (interaction.isRoleSelectMenu()) return surRole(interaction, cle, args);
  if (interaction.isModalSubmit()) return surFormulaire(interaction, cle, args);
  return undefined;
}

module.exports = { gererBoutiqueAdmin, vuePanneauBoutique };
