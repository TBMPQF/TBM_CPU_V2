// Salon des rôles : règles pures (validations, calculs, rendu des messages).
// Aucun échange avec Discord ici : les écrans et les appels sont dans interactions/salonRoles.js.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { buildBaseSelectMenuRow } = require("./menuSetconfig");
const { ligneStatut, boutonSalon } = require("./ecranSetconfig");

const MAX_CATEGORIES = 5;
const MAX_ROLES_PAR_CATEGORIE = 25;
const NOM_CATEGORIE_DEFAUT = "Rôles";
const NOM_CATEGORIE_LEGACY = "DefaultMenu";
const COULEUR = "#b3c7ff";
const ID_OUVRIR_PANNEAU = "ROLEPANEL_OUVRIR";
// Un champ d'embed reste sous 1024 caractères ; 900 laisse de la marge pour le total de 6000 caractères.
const LIMITE_CHAMP_EMBED = 900;
const TEXTE_MEMBRE = "🎭 **Tes rôles** : coche ou décoche, la modification est appliquée tout de suite. Seul toi vois ce message.";

// Permissions qui donnent du pouvoir sur le serveur : un rôle qui en a ne peut pas être proposé dans le panneau.
const PERMISSIONS_SENSIBLES = {
  Administrator: "Administrateur",
  ManageGuild: "Gérer le serveur",
  ManageRoles: "Gérer les rôles",
  ManageChannels: "Gérer les salons",
  ManageWebhooks: "Gérer les webhooks",
  BanMembers: "Bannir des membres",
  KickMembers: "Expulser des membres",
  ModerateMembers: "Exclure temporairement des membres",
  ManageMessages: "Gérer les messages",
  MentionEveryone: "Mentionner @everyone",
};

// Emoji : un emoji personnalisé (<:nom:id> ou <a:nom:id>) ou un seul emoji Unicode
// (drapeaux, séquences avec ZWJ, tons de peau, touches numériques inclus).
const EMOJI_PERSONNALISE = /^<(a?):(\w{2,32}):(\d{17,20})>$/;
const EMOJI_UNICODE = /^(?:\p{Regional_Indicator}{2}|(?:\p{Extended_Pictographic}|[0-9#*]️?⃣)[️\u{1F3FB}-\u{1F3FF}]*(?:‍(?:\p{Extended_Pictographic}|\p{Regional_Indicator})[️\u{1F3FB}-\u{1F3FF}]*)*)$/u;

// ---------- Catégories et rôles ----------

// Les anciennes données rangeaient tout dans « DefaultMenu » : on l'affiche comme « Rôles ».
function nomCategorie(menu) {
  return menu.menuName === NOM_CATEGORIE_LEGACY ? NOM_CATEGORIE_DEFAUT : menu.menuName;
}

function trouverCategorie(menus, nom) {
  const cle = String(nom ?? "").trim().toLowerCase();
  return (menus ?? []).find((menu) => nomCategorie(menu).toLowerCase() === cle) ?? null;
}

function trouverRole(menus, roleId) {
  for (const menu of menus ?? []) {
    const entree = menu.roles.find((r) => r.roleId === roleId);
    if (entree) return { menu, entree };
  }
  return null;
}

// Un rôle tel qu'il s'affiche. Les anciens rôles gardaient leur emoji dans le nom affiché : on le sépare.
function lireRole(entree) {
  const brut = entree.displayName || entree.roleName || "Rôle";
  const description = entree.description || null;
  if (entree.emoji) {
    return { roleId: entree.roleId, emoji: entree.emoji, libelle: brut, description };
  }
  const ancien = String(brut).match(/<:\w+:\d+>/);
  const libelle = ancien ? brut.replace(ancien[0], "").trim() : brut;
  return {
    roleId: entree.roleId,
    emoji: ancien ? ancien[0] : null,
    libelle: libelle || entree.roleName || "Rôle",
    description,
  };
}

// ---------- Emoji ----------

// Renvoie la valeur à enregistrer (ou null si vide). possedeEmoji(id) dit si l'emoji personnalisé vient de ce serveur.
function analyserEmoji(texte, possedeEmoji = () => true) {
  const valeur = String(texte ?? "").trim();
  if (!valeur) return { valide: true, emoji: null };

  const personnalise = valeur.match(EMOJI_PERSONNALISE);
  if (personnalise) {
    return possedeEmoji(personnalise[3])
      ? { valide: true, emoji: valeur }
      : { valide: false, erreur: "Cet emoji personnalisé ne vient pas de ce serveur : je ne pourrai pas l'afficher." };
  }

  if (EMOJI_UNICODE.test(valeur)) return { valide: true, emoji: valeur };
  return { valide: false, erreur: "L'emoji doit être un seul emoji (par exemple 🎮) ou un emoji de ce serveur." };
}

// ---------- Droits ----------

function permissionsSensibles(role) {
  if (!role?.permissions) return [];
  return Object.keys(PERMISSIONS_SENSIBLES).filter((nom) => role.permissions.has(PermissionFlagsBits[nom], false));
}

// Pourquoi je ne peux pas proposer ce rôle ? Renvoie null s'il est proposable.
function raisonRoleRefuse(guild, role, moi) {
  if (!role) return "ce rôle n'existe plus sur le serveur";
  if (role.id === guild.id) return "@everyone ne peut pas être proposé";
  if (role.managed) return "ce rôle est géré par une intégration (bot ou abonnement)";
  if (!moi) return "je n'arrive pas à lire mon rôle sur le serveur";
  if (role.position >= moi.roles.highest.position) {
    return "ce rôle est au-dessus de mon rôle le plus élevé (place mon rôle au-dessus dans les paramètres du serveur)";
  }
  const sensibles = permissionsSensibles(role);
  if (sensibles.length) {
    return `ce rôle donne des pouvoirs sensibles (${sensibles.map((nom) => PERMISSIONS_SENSIBLES[nom]).join(", ")})`;
  }
  return null;
}

// ---------- Validations ----------

// Un rôle peut-il entrer dans le panneau ? Renvoie le message d'erreur, ou null.
function verifierRoleAjoutable(guild, role, moi, menus) {
  const raison = raisonRoleRefuse(guild, role, moi);
  if (raison) return `Impossible de proposer ce rôle : ${raison}.`;
  const dejaLa = trouverRole(menus, role.id);
  if (dejaLa) return `Ce rôle est déjà dans le panneau, dans la catégorie « ${nomCategorie(dejaLa.menu)} ».`;
  return null;
}

// Une catégorie peut-elle recevoir un rôle de plus ? (5 catégories et 25 rôles par catégorie au maximum)
function verifierPlace(menus, nom) {
  const existante = trouverCategorie(menus, nom);
  if (existante) {
    return existante.roles.length >= MAX_ROLES_PAR_CATEGORIE
      ? `La catégorie « ${nomCategorie(existante)} » est pleine (${MAX_ROLES_PAR_CATEGORIE} rôles au maximum).`
      : null;
  }
  return (menus ?? []).length >= MAX_CATEGORIES
    ? `Il y a déjà ${MAX_CATEGORIES} catégories, c'est le maximum. Range ce rôle dans une catégorie existante.`
    : null;
}

// Vérifie les champs saisis dans la fenêtre d'ajout ou de modification d'un rôle.
function validerSaisieRole(saisie, possedeEmoji) {
  const libelle = String(saisie.libelle ?? "").trim();
  if (!libelle) return { ok: false, erreur: "Le nom affiché est obligatoire." };
  if (libelle.length > 80) return { ok: false, erreur: "Le nom affiché ne dépasse pas 80 caractères." };

  const emoji = analyserEmoji(saisie.emoji, possedeEmoji);
  if (!emoji.valide) return { ok: false, erreur: emoji.erreur };

  const description = String(saisie.description ?? "").trim();
  if (description.length > 100) return { ok: false, erreur: "La description ne dépasse pas 100 caractères." };

  const categorie = String(saisie.categorie ?? "").trim() || NOM_CATEGORIE_DEFAUT;
  if (categorie.length > 40) return { ok: false, erreur: "Le nom de catégorie ne dépasse pas 40 caractères." };

  return {
    ok: true,
    valeurs: { libelle, emoji: emoji.emoji, description: description || null, categorie },
  };
}

// ---------- Calculs ----------

// Compare ce que le membre a coché à ce qu'il possède. Seuls les rôles autorisés dans la catégorie comptent :
// une valeur falsifiée (rôle hors de la catégorie) n'a donc aucun effet.
function calculerChangements({ choisis, possedes, autorises }) {
  const ajouter = [];
  const retirer = [];
  for (const roleId of autorises) {
    const veut = choisis.has(roleId);
    const possede = possedes.has(roleId);
    if (veut && !possede) ajouter.push(roleId);
    if (!veut && possede) retirer.push(roleId);
  }
  return { ajouter, retirer };
}

// Catégories telles que les membres les voient : seulement les rôles que je peux attribuer.
function categoriesAffichees(menus, estAttribuable) {
  return (menus ?? [])
    .map((menu) => ({
      id: String(menu._id),
      nom: nomCategorie(menu),
      roles: menu.roles
        .filter((entree) => estAttribuable(entree.roleId))
        .slice(0, MAX_ROLES_PAR_CATEGORIE)
        .map(lireRole),
    }))
    .filter((categorie) => categorie.roles.length > 0)
    .slice(0, MAX_CATEGORIES);
}

function resumeModification({ ajoutes, retires, echecs }) {
  const lignes = [];
  if (ajoutes.length) lignes.push(`✅ Ajouté : ${ajoutes.join(", ")}`);
  if (retires.length) lignes.push(`🗑️ Retiré : ${retires.join(", ")}`);
  if (echecs.length) {
    lignes.push(`⚠️ Impossible de modifier : ${echecs.join(", ")}. Demande à un administrateur de vérifier ces rôles.`);
  }
  if (!lignes.length) lignes.push("Rien à changer.");
  return lignes.join("\n");
}

// ---------- Rendu : texte ----------

function tronquer(texte, max) {
  const valeur = String(texte ?? "");
  return valeur.length > max ? `${valeur.slice(0, max - 1)}…` : valeur;
}

// Assemble des lignes dans une limite de caractères. Ce qui ne tient pas est signalé par « … et N autre(s) ».
function assemblerLignes(lignes, max) {
  const retenues = [];
  let longueur = 0;
  for (const ligne of lignes) {
    const suivant = longueur + ligne.length + 1;
    if (suivant > max - 30) break;
    retenues.push(ligne);
    longueur = suivant;
  }
  const masquees = lignes.length - retenues.length;
  if (masquees > 0) retenues.push(`… et ${masquees} autre${masquees > 1 ? "s" : ""}`);
  return retenues.join("\n") || "—";
}

function ligneRole(role) {
  const debut = role.emoji ? `${role.emoji} ` : "• ";
  const description = role.description ? ` — ${role.description}` : "";
  return `${debut}**${role.libelle}**${description}`;
}

function statutPanneau(config, doc) {
  if (!config?.roleChannelID) return "❌ Aucun salon choisi.";
  if (!doc?.panneauMessageID) return "📭 Pas encore publié : clique sur « Envoyer le panneau ».";
  if (!doc.panneauAJour) return "⚠️ Modifié depuis la dernière publication : publie-le pour mettre le salon à jour.";
  return "✅ À jour dans le salon des rôles.";
}

function resumeContenu(menus) {
  if (!menus.length) return "Aucun rôle proposé pour l'instant.";
  return menus
    .map((menu) => `**${nomCategorie(menu)}** : ${menu.roles.length} rôle${menu.roles.length > 1 ? "s" : ""}`)
    .join("\n");
}

// Ce qui peut empêcher un rôle d'apparaître ou d'être attribué, pour l'administrateur.
function avertissementsRoles(guild, menus, moi) {
  const lignes = [];
  if (moi && !moi.permissions.has(PermissionFlagsBits.ManageRoles)) {
    lignes.push("Il me manque la permission **Gérer les rôles** : aucun rôle ne pourra être attribué.");
  }
  for (const menu of menus) {
    for (const entree of menu.roles) {
      const raison = raisonRoleRefuse(guild, guild.roles.cache.get(entree.roleId) ?? null, moi);
      if (raison) lignes.push(`**${lireRole(entree).libelle}** : ${raison}. Il n'apparaît pas dans le panneau.`);
    }
  }
  return lignes;
}

// ---------- Rendu : panneau public et menus du membre ----------

function construireEmbedPanneau(categories, { intro, nomServeur, icone }) {
  const embed = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle("🎭 Choisis tes rôles")
    .setDescription(intro);
  for (const categorie of categories) {
    embed.addFields({
      name: tronquer(categorie.nom, 250),
      value: assemblerLignes(categorie.roles.map(ligneRole), LIMITE_CHAMP_EMBED),
    });
  }
  const pied = { text: `Cordialement, l'équipe ${nomServeur}` };
  if (icone) pied.iconURL = icone;
  return embed.setFooter(pied);
}

// Message public : un embed et un seul bouton. Les choix se font ensuite en éphémère.
function construirePanneau(categories, options) {
  return {
    embeds: [construireEmbedPanneau(categories, options)],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(ID_OUVRIR_PANNEAU)
          .setLabel("Choisir mes rôles")
          .setEmoji("🎭")
          .setStyle(ButtonStyle.Primary),
      ),
    ],
  };
}

// Un menu par catégorie. Les rôles déjà possédés sont cochés ; décocher retire le rôle.
function construireMenusMembre(categories, possedes) {
  return categories.slice(0, MAX_CATEGORIES).map((categorie) => {
    const options = categorie.roles.slice(0, MAX_ROLES_PAR_CATEGORIE).map((role) => {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(tronquer(role.libelle, 100))
        .setValue(role.roleId)
        .setDefault(possedes.has(role.roleId));
      if (role.emoji) option.setEmoji(role.emoji);
      if (role.description) option.setDescription(tronquer(role.description, 100));
      return option;
    });
    return new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`ROLEPANEL_CAT|${categorie.id}`)
        .setPlaceholder(tronquer(categorie.nom, 150))
        .setMinValues(0)
        .setMaxValues(options.length)
        .addOptions(options),
    );
  });
}

// ---------- Rendu : /setconfig → Rôles Menu ----------

function bouton(id, libelle, emoji, style, desactive = false) {
  return new ButtonBuilder()
    .setCustomId(id)
    .setLabel(libelle)
    .setEmoji(emoji)
    .setStyle(style)
    .setDisabled(desactive);
}

function rangee(...composants) {
  return new ActionRowBuilder().addComponents(...composants);
}

function selecteurCategories(action, menus) {
  return rangee(
    new StringSelectMenuBuilder()
      .setCustomId(`ROLECHANNEL_CAT|${action}`)
      .setPlaceholder(action === "modifier" ? "Dans quelle catégorie est le rôle ?" : "De quelle catégorie retirer des rôles ?")
      .addOptions(menus.map((menu) => new StringSelectMenuOptionBuilder()
        .setLabel(tronquer(nomCategorie(menu), 100))
        .setValue(String(menu._id))
        .setDescription(`${menu.roles.length} rôle(s)`))),
  );
}

// « modifier » : un seul rôle. « retirer » : plusieurs rôles à la fois.
function selecteurRoles(action, menu) {
  const multi = action === "retirer";
  const options = menu.roles.slice(0, MAX_ROLES_PAR_CATEGORIE).map((entree) => {
    const role = lireRole(entree);
    const option = new StringSelectMenuOptionBuilder()
      .setLabel(tronquer(role.libelle, 100))
      .setValue(role.roleId);
    if (role.emoji) option.setEmoji(role.emoji);
    if (role.description) option.setDescription(tronquer(role.description, 100));
    return option;
  });
  return rangee(
    new StringSelectMenuBuilder()
      .setCustomId(`ROLECHANNEL_ROLES|${action}|${menu._id}`)
      .setPlaceholder(multi ? "Quels rôles retirer du panneau ?" : "Quel rôle modifier ?")
      .setMinValues(1)
      .setMaxValues(multi ? options.length : 1)
      .addOptions(options),
  );
}

function selecteurRoleAjout() {
  return rangee(
    new RoleSelectMenuBuilder()
      .setCustomId("ROLECHANNEL_ROLE|ajout")
      .setPlaceholder("Quel rôle proposer ?")
      .setMinValues(1)
      .setMaxValues(1),
  );
}

function selecteurSalon() {
  return rangee(
    new ChannelSelectMenuBuilder()
      .setCustomId("ROLECHANNEL_SALON_SELECT")
      .setPlaceholder("Salon des rôles")
      .setChannelTypes(ChannelType.GuildText)
      .setMinValues(1)
      .setMaxValues(1),
  );
}

// Écran secondaire : un titre, un texte, des rangées, puis Retour et la liste de configuration.
function vueEcran({ titre, texte, rangees }) {
  return {
    embeds: [new EmbedBuilder().setColor(COULEUR).setTitle(titre).setDescription(texte)],
    components: [
      ...rangees,
      rangee(bouton("ROLECHANNEL_ACCUEIL", "Retour", "⬅️", ButtonStyle.Secondary)),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

function vueEcranRoles(action, menu) {
  const titre = action === "modifier" ? "✏️ Modifier un rôle" : "🗑️ Retirer des rôles du panneau";
  const texte = action === "modifier"
    ? `Choisis le rôle à modifier dans **${nomCategorie(menu)}**.`
    : `Coche les rôles à retirer du panneau dans **${nomCategorie(menu)}**. Ils restent attribués aux membres qui les ont déjà.`;
  return vueEcran({ titre, texte, rangees: [selecteurRoles(action, menu)] });
}

function vueEcranCategories(action, menus) {
  const titre = action === "modifier" ? "✏️ Modifier un rôle" : "🗑️ Retirer des rôles du panneau";
  return vueEcran({
    titre,
    texte: "Dans quelle catégorie se trouve le rôle ?",
    rangees: [selecteurCategories(action, menus)],
  });
}

function vueEcranAjout() {
  return vueEcran({
    titre: "➕ Ajouter un rôle",
    texte: "Choisis le rôle à proposer dans le panneau. Tu donneras ensuite son nom affiché, son emoji, sa description et sa catégorie.",
    rangees: [selecteurRoleAjout()],
  });
}

function vueEcranSalon() {
  return vueEcran({
    titre: "📍 Salon des rôles",
    texte: "Choisis le salon où le panneau est publié. Si tu changes de salon, l'ancien panneau est supprimé.",
    rangees: [selecteurSalon()],
  });
}

function vueEcranReset() {
  return vueEcran({
    titre: "❌ Réinitialiser le salon des rôles ?",
    texte: "Le panneau est supprimé du salon, ainsi que les rôles proposés et le salon choisi. Les membres gardent les rôles qu'ils ont déjà.",
    rangees: [rangee(bouton("ROLECHANNEL_RESET_OUI", "Oui, réinitialiser", "❌", ButtonStyle.Danger))],
  });
}

// Écran principal de /setconfig → Rôles Menu.
function construireVueAdmin({ salonDefini, salonNom, menus, statut, avertissements, note }) {
  const nbRoles = menus.reduce((total, menu) => total + menu.roles.length, 0);
  const embed = new EmbedBuilder()
    .setColor(COULEUR)
    .setTitle("`丨𝐂onfiguration 𝐑ôles 𝐌enu丨`")
    .setDescription(
      [
        ...(note ? [note, ""] : []),
        "🎭丨**𝐋e panneau des rôles, à cocher en un clic !**",
        "",
        "- **𝐋e panneau ?** 𝐋es membres y cochent eux-mêmes leurs rôles 🖱️",
        "- **𝐒ans spam ?** 𝐈l se met à jour sur place 🧹",
        "- **𝐄tapes ?** 𝐀joute les rôles, vérifie les avertissements, puis envoie le panneau 📤",
        "",
        ligneStatut("📌", "𝐒alon actuel", salonDefini ? `#${salonNom}` : null),
        `📤 **𝐏anneau** : ${statut}`,
      ].join("\n")
    )
    .addFields({ name: "🗂️ Rôles proposés", value: resumeContenu(menus) });
  if (avertissements.length) {
    embed.addFields({ name: "⚠️ À vérifier", value: assemblerLignes(avertissements, 1000) });
  }
  return {
    embeds: [embed],
    components: [
      rangee(
        bouton("ROLECHANNEL_AJOUTER", "𝐀jouter un rôle", "➕", ButtonStyle.Success),
        bouton("ROLECHANNEL_MODIFIER", "𝐌odifier", "✏️", ButtonStyle.Primary, nbRoles === 0),
        bouton("ROLECHANNEL_RETIRER", "𝐑etirer", "🗑️", ButtonStyle.Secondary, nbRoles === 0),
        boutonSalon("ROLECHANNEL_SALON", salonDefini),
      ),
      rangee(
        bouton("ROLECHANNEL_PUBLIER", "𝐄nvoyer le panneau", "✔️", ButtonStyle.Success, !salonDefini || nbRoles === 0),
        bouton("ROLECHANNEL_RESET", "𝐑éinitialiser", "❌", ButtonStyle.Danger, !salonDefini && nbRoles === 0),
      ),
      buildBaseSelectMenuRow("after"),
    ],
  };
}

// ---------- Fenêtre d'ajout ou de modification ----------

function construireModalRole(action, roleId, valeurs = {}) {
  const champ = (id, libelle, { valeur, max, requis = false, exemple }) => {
    const saisie = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(libelle)
      .setStyle(TextInputStyle.Short)
      .setRequired(requis)
      .setMaxLength(max);
    if (valeur) saisie.setValue(String(valeur).slice(0, max));
    if (exemple) saisie.setPlaceholder(exemple);
    return new ActionRowBuilder().addComponents(saisie);
  };
  return new ModalBuilder()
    .setCustomId(`ROLECHANNEL_MODAL|${action}|${roleId}`)
    .setTitle(action === "ajout" ? "Ajouter un rôle au panneau" : "Modifier le rôle")
    .addComponents(
      champ("libelle", "Nom affiché", { valeur: valeurs.libelle, max: 80, requis: true, exemple: "Ex. Valorant" }),
      champ("emoji", "Emoji (facultatif)", { valeur: valeurs.emoji, max: 80, exemple: "Ex. 🎮" }),
      champ("description", "Description (facultatif)", { valeur: valeurs.description, max: 100, exemple: "Ex. Pour les parties classées" }),
      champ("categorie", "Catégorie (vide = Rôles)", { valeur: valeurs.categorie, max: 40, exemple: "Ex. Jeux" }),
    );
}

module.exports = {
  MAX_CATEGORIES,
  MAX_ROLES_PAR_CATEGORIE,
  ID_OUVRIR_PANNEAU,
  TEXTE_MEMBRE,
  PERMISSIONS_SENSIBLES,
  analyserEmoji,
  nomCategorie,
  trouverCategorie,
  trouverRole,
  lireRole,
  permissionsSensibles,
  raisonRoleRefuse,
  verifierRoleAjoutable,
  verifierPlace,
  validerSaisieRole,
  calculerChangements,
  categoriesAffichees,
  resumeModification,
  construirePanneau,
  construireMenusMembre,
  statutPanneau,
  resumeContenu,
  avertissementsRoles,
  construireVueAdmin,
  vueEcranRoles,
  vueEcranCategories,
  vueEcranAjout,
  vueEcranSalon,
  vueEcranReset,
  construireModalRole,
  assemblerLignes,
  tronquer,
};
