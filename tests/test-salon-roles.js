"use strict";
// Tests du salon des rôles : règles de validation, panneau public, choix des membres, écrans /setconfig.
// Lancement : node tests/test-salon-roles.js (depuis la racine du dépôt).
// Aucun réseau ni base de données : les modèles et les objets Discord sont factices.
const assert = require("assert");
const path = require("path");
const { ChannelType, PermissionFlagsBits, PermissionsBitField } = require("discord.js");

const RACINE = path.join(__dirname, "..");

// ---------- Modèles factices (remplacés avant le chargement du module testé) ----------

const magasin = { config: null, menus: null };

const fauxConfig = {
  findOne: async () => magasin.config,
  findOneAndUpdate: async (filtre, miseAJour) => {
    magasin.config = Object.assign(magasin.config ?? {}, miseAJour);
    return magasin.config;
  },
  updateOne: async (filtre, miseAJour) => {
    magasin.config = Object.assign(magasin.config ?? {}, miseAJour);
    return { acknowledged: true };
  },
};

// Enregistrement des menus. Comme mongoose : une lecture renvoie une copie, et seul save() écrit.
// Une modification refusée avant save() ne doit donc jamais apparaître dans l'enregistrement.
function nouveauDocument(donnees) {
  return {
    panneauMessageID: null,
    panneauChannelID: null,
    panneauAJour: false,
    menus: [],
    ...donnees,
  };
}

function instancier(enregistrement) {
  const doc = JSON.parse(JSON.stringify(enregistrement));
  doc.save = async () => {
    const { save, ...donnees } = doc;
    magasin.menus = JSON.parse(JSON.stringify(donnees));
  };
  return doc;
}

const fauxRoleMenu = {
  findOne: async () => (magasin.menus ? instancier(magasin.menus) : null),
  create: async (donnees) => {
    magasin.menus = nouveauDocument(donnees);
    return instancier(magasin.menus);
  },
  deleteOne: async () => {
    magasin.menus = null;
  },
};

function remplacer(fichier, exportation) {
  require.cache[fichier] = { id: fichier, filename: fichier, loaded: true, exports: exportation, children: [], paths: [] };
}
remplacer(path.join(RACINE, "models", "serverConfig.js"), fauxConfig);
remplacer(path.join(RACINE, "models", "serverRoleMenu.js"), fauxRoleMenu);

const regles = require(path.join(RACINE, "utils", "salonRoles.js"));
const { gererSalonRoles, vueSalonRoles } = require(path.join(RACINE, "interactions", "salonRoles.js"));

// ---------- Objets Discord factices ----------

const POSITION_BOT = 50;
const moi = {
  id: "bot",
  roles: { highest: { position: POSITION_BOT } },
  permissions: new PermissionsBitField(PermissionFlagsBits.ManageRoles),
};

function role(id, { position = 10, managed = false, permissions = 0n, nom = `Rôle ${id}` } = {}) {
  return { id, name: nom, position, managed, permissions: new PermissionsBitField(permissions) };
}

function membre(id, rolesPossedes) {
  const cache = new Map(rolesPossedes.map((r) => [r, { id: r }]));
  return {
    id,
    roles: {
      cache,
      add: async (roleId) => { cache.set(roleId, { id: roleId }); },
      remove: async (roleId) => { cache.delete(roleId); },
    },
  };
}

function serveur(roles, salons = [], membres = new Map()) {
  const salonsParId = new Map(salons.map((s) => [s.id, s]));
  return {
    id: "S1",
    name: "Serveur test",
    client: { user: { id: "bot" } },
    roles: { cache: new Map(roles.map((r) => [r.id, r])) },
    emojis: { cache: new Map([["123456789012345678", { id: "123456789012345678" }]]) },
    members: {
      me: moi,
      fetch: async (id) => {
        if (!membres.has(id)) throw new Error(`membre ${id} introuvable (test)`);
        return membres.get(id);
      },
    },
    channels: {
      cache: salonsParId,
      fetch: async (id) => salonsParId.get(id) ?? null,
    },
    iconURL: () => null,
  };
}

function composantsJson(payload) {
  return payload.components.map((ligne) => ({
    components: ligne.toJSON().components.map((c) => ({ customId: c.custom_id })),
  }));
}

// Message factice. `base` permet de simuler un message déjà présent dans le salon.
function messageFactice(id, payload, salonParent, magasinMessages, base = null) {
  const message = {
    id,
    author: { id: "bot" },
    components: base?.components ?? (payload ? composantsJson(payload) : []),
    edit: async (nouveau) => {
      salonParent.editions += 1;
      message.components = composantsJson(nouveau);
      return message;
    },
    delete: async () => {
      salonParent.suppressions += 1;
      magasinMessages.delete(id);
    },
  };
  return message;
}

let compteurMessages = 0;
function salon(id, nom, messagesExistants = []) {
  const magasinMessages = new Map();
  const canal = {
    id,
    name: nom,
    type: ChannelType.GuildText,
    client: { user: { id: "bot" } },
    envois: 0,
    editions: 0,
    suppressions: 0,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      fetch: async (arg) => {
        if (typeof arg === "string") {
          const trouve = magasinMessages.get(arg);
          if (!trouve) throw new Error("Unknown Message (test)");
          return trouve;
        }
        return new Map(magasinMessages);
      },
    },
    send: async (payload) => {
      canal.envois += 1;
      const message = messageFactice(`m${++compteurMessages}`, payload, canal, magasinMessages);
      magasinMessages.set(message.id, message);
      return message;
    },
  };
  for (const existant of messagesExistants) {
    magasinMessages.set(existant.id, messageFactice(existant.id, null, canal, magasinMessages, existant));
  }
  return canal;
}

function interaction({ guild, customId, values = [], utilisateur = "u1", admin = true, depuisMessage = true, champs = {} }) {
  const trace = { reponses: [], mises: [], editions: [], modale: null };
  return {
    customId,
    values,
    guild,
    user: { id: utilisateur },
    memberPermissions: { has: () => admin },
    deferred: false,
    replied: false,
    isFromMessage: () => depuisMessage,
    fields: { getTextInputValue: (nom) => champs[nom] ?? "" },
    deferUpdate: async function () { this.deferred = true; },
    update: async (payload) => { trace.mises.push(payload); },
    reply: async (payload) => { trace.reponses.push(payload); },
    editReply: async (payload) => { trace.editions.push(payload); },
    showModal: async (modale) => { trace.modale = modale; },
    trace,
  };
}

function categorieJeux() {
  return {
    _id: "cat-jeux",
    menuName: "Jeux",
    roles: [
      { _id: "x1", roleName: "Valorant", roleId: "r1", displayName: "Valorant", emoji: "🎮", description: "Compétitif" },
      { _id: "x2", roleName: "Apex", roleId: "r2", displayName: "Apex", emoji: null, description: null },
    ],
  };
}

// ---------- Tests ----------

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Règles pures

test("emoji : un seul emoji ou un emoji du serveur", () => {
  for (const ok of ["🎮", "❤️", "👍🏽", "🇫🇷", "1️⃣", "👨‍👩‍👧", "<:bleu:123456789012345678>", "<a:anim:223456789012345678>"]) {
    assert.strictEqual(regles.analyserEmoji(ok, () => true).valide, true, `refusé à tort : ${ok}`);
  }
  for (const ko of ["abc", "🎮🎮", "1", "<:x:12>"]) {
    assert.strictEqual(regles.analyserEmoji(ko, () => true).valide, false, `accepté à tort : ${ko}`);
  }
  assert.strictEqual(regles.analyserEmoji("", () => true).emoji, null);
  assert.strictEqual(regles.analyserEmoji("<:bleu:123456789012345678>", () => false).valide, false, "emoji d'un autre serveur accepté");
});

test("anciens rôles : l'emoji est sorti du nom affiché", () => {
  const ancien = regles.lireRole({ roleId: "r1", roleName: "Bleu", displayName: "<:bleu:123456789012345678> Bleu", description: null });
  assert.deepStrictEqual({ emoji: ancien.emoji, libelle: ancien.libelle }, { emoji: "<:bleu:123456789012345678>", libelle: "Bleu" });
  const nouveau = regles.lireRole({ roleId: "r2", roleName: "Apex", displayName: "Apex Legends", emoji: "🎮", description: "Battle royale" });
  assert.deepStrictEqual(
    { emoji: nouveau.emoji, libelle: nouveau.libelle, description: nouveau.description },
    { emoji: "🎮", libelle: "Apex Legends", description: "Battle royale" },
  );
});

test("rôles refusés : @everyone, inexistant, géré, au-dessus du bot, pouvoirs sensibles", () => {
  const g = serveur([]);
  assert.match(regles.raisonRoleRefuse(g, role("S1"), moi), /@everyone/);
  assert.match(regles.raisonRoleRefuse(g, null, moi), /n'existe plus/);
  assert.match(regles.raisonRoleRefuse(g, role("b", { managed: true }), moi), /intégration/);
  assert.match(regles.raisonRoleRefuse(g, role("h", { position: 60 }), moi), /au-dessus/);
  assert.match(regles.raisonRoleRefuse(g, role("a", { permissions: PermissionFlagsBits.Administrator }), moi), /Administrateur/);
  assert.match(
    regles.raisonRoleRefuse(g, role("m", { permissions: PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageMessages }), moi),
    /Gérer le serveur/,
  );
  assert.strictEqual(regles.raisonRoleRefuse(g, role("ok", { permissions: PermissionFlagsBits.SendMessages }), moi), null);
});

test("choix du membre : seules les valeurs de la catégorie comptent", () => {
  const { ajouter, retirer } = regles.calculerChangements({
    choisis: new Set(["r2", "r9"]),
    possedes: new Set(["r1"]),
    autorises: ["r1", "r2"],
  });
  assert.deepStrictEqual(ajouter, ["r2"]);
  assert.deepStrictEqual(retirer, ["r1"]);
  assert.deepStrictEqual(
    regles.calculerChangements({ choisis: new Set(["r1"]), possedes: new Set(["r1"]), autorises: ["r1"] }),
    { ajouter: [], retirer: [] },
  );
});

test("limites : 5 catégories et 25 rôles par catégorie", () => {
  const menus = Array.from({ length: 5 }, (_, i) => ({ _id: `c${i}`, menuName: `Cat ${i}`, roles: [{ roleId: `x${i}` }] }));
  assert.match(regles.verifierPlace(menus, "Nouvelle"), /5 catégories/);
  assert.strictEqual(regles.verifierPlace(menus, "Cat 2"), null);
  const pleine = [{ _id: "p", menuName: "Pleine", roles: Array.from({ length: 25 }, (_, i) => ({ roleId: `p${i}` })) }];
  assert.match(regles.verifierPlace(pleine, "Pleine"), /pleine/);
  assert.strictEqual(regles.verifierPlace([], "Neuve"), null);
});

test("saisie d'un rôle : nom obligatoire, emoji valide, catégorie par défaut", () => {
  const possede = () => true;
  assert.strictEqual(regles.validerSaisieRole({ libelle: "  " }, possede).ok, false);
  assert.strictEqual(regles.validerSaisieRole({ libelle: "Apex", emoji: "abc" }, possede).ok, false);
  const ok = regles.validerSaisieRole({ libelle: " Apex ", emoji: "🎮", description: "", categorie: "" }, possede);
  assert.deepStrictEqual(ok.valeurs, { libelle: "Apex", emoji: "🎮", description: null, categorie: "Rôles" });
  assert.strictEqual(regles.validerSaisieRole({ libelle: "Apex", description: "x".repeat(101) }, possede).ok, false);
});

test("menus du membre : rôles possédés cochés, maximum = nombre d'options", () => {
  const categories = [{
    id: "cat1",
    nom: "Jeux",
    roles: [
      { roleId: "r1", libelle: "Valorant", emoji: "🎮", description: null },
      { roleId: "r2", libelle: "Apex", emoji: null, description: "Battle royale" },
    ],
  }];
  const menu = regles.construireMenusMembre(categories, new Set(["r2"]))[0].toJSON().components[0];
  assert.strictEqual(menu.custom_id, "ROLEPANEL_CAT|cat1");
  assert.strictEqual(menu.min_values, 0);
  assert.strictEqual(menu.max_values, 2);
  assert.deepStrictEqual(menu.options.map((o) => o.default), [false, true]);
});

test("panneau public : champs sous 1024 caractères, embed sous 6000", () => {
  const categories = Array.from({ length: 5 }, (_, c) => ({
    id: `c${c}`,
    nom: `Catégorie ${c}`,
    roles: Array.from({ length: 25 }, (_, r) => ({
      roleId: `r${c}${r}`,
      libelle: `Rôle très long numéro ${r} `.repeat(3),
      emoji: "🎮",
      description: "Une description assez longue pour remplir la ligne ".repeat(2),
    })),
  }));
  const panneau = regles.construirePanneau(categories, {
    intro: "Texte d'introduction. ".repeat(30),
    nomServeur: "Serveur",
    icone: null,
  });
  const data = panneau.embeds[0].toJSON();
  for (const champ of data.fields) {
    assert.ok(champ.value.length <= 1024, `champ trop long : ${champ.value.length}`);
  }
  const total = (data.title?.length ?? 0) + (data.description?.length ?? 0) + (data.footer?.text?.length ?? 0)
    + data.fields.reduce((somme, champ) => somme + champ.name.length + champ.value.length, 0);
  assert.ok(total <= 6000, `embed trop gros : ${total}`);
  assert.strictEqual(panneau.components[0].toJSON().components[0].custom_id, "ROLEPANEL_OUVRIR");
});

test("catégories affichées : anciennes données renommées, rôles non attribuables masqués", () => {
  const menus = [{
    _id: "d",
    menuName: "DefaultMenu",
    roles: [
      { roleId: "r1", roleName: "Bleu", displayName: "<:bleu:123456789012345678> Bleu" },
      { roleId: "r9", roleName: "Caché", displayName: "Caché" },
    ],
  }];
  const affichees = regles.categoriesAffichees(menus, (id) => id === "r1");
  assert.strictEqual(affichees[0].nom, "Rôles");
  assert.deepStrictEqual(affichees[0].roles.map((r) => r.roleId), ["r1"]);
});

test("fenêtre d'ajout : identifiants des champs et de l'action", () => {
  const json = regles.construireModalRole("ajout", "r1", { libelle: "Apex", categorie: "Jeux" }).toJSON();
  assert.strictEqual(json.custom_id, "ROLECHANNEL_MODAL|ajout|r1");
  const champs = json.components.map((ligne) => ligne.components[0]);
  assert.deepStrictEqual(champs.map((c) => c.custom_id), ["libelle", "emoji", "description", "categorie"]);
  assert.strictEqual(champs[0].required, true);
  assert.strictEqual(champs[0].value, "Apex");
  assert.strictEqual(champs[3].max_length, 40);
});

test("écran admin : publier et modifier désactivés quand rien n'est prêt", () => {
  const etat = (vue, id) => vue.components.flatMap((ligne) => ligne.toJSON().components).find((c) => c.custom_id === id);
  const vide = regles.construireVueAdmin({ salonDefini: false, salonNom: "", menus: [], statut: "x", avertissements: [], note: null });
  assert.strictEqual(etat(vide, "ROLECHANNEL_PUBLIER").disabled, true);
  assert.strictEqual(etat(vide, "ROLECHANNEL_MODIFIER").disabled, true);
  const pret = regles.construireVueAdmin({ salonDefini: true, salonNom: "roles", menus: [categorieJeux()], statut: "x", avertissements: [], note: null });
  assert.notStrictEqual(etat(pret, "ROLECHANNEL_PUBLIER").disabled, true);
  assert.notStrictEqual(etat(pret, "ROLECHANNEL_MODIFIER").disabled, true);
});

// Routeur et anciens écrans

test("routeur : ignore les interactions étrangères", async () => {
  assert.strictEqual(await gererSalonRoles(interaction({ guild: serveur([]), customId: "BOUTIQUE_X" })), false);
  assert.strictEqual(await gererSalonRoles({ customId: undefined }), false);
});

test("anciens boutons : message qui invite à rouvrir /setconfig", async () => {
  const i = interaction({ guild: serveur([]), customId: "ROLECHANNEL_PUSH" });
  assert.strictEqual(await gererSalonRoles(i), true);
  assert.match(i.trace.reponses[0].content, /rouvre/);
});

test("administration : réservée aux administrateurs", async () => {
  const i = interaction({ guild: serveur([role("r1")]), customId: "ROLECHANNEL_AJOUTER", admin: false });
  await gererSalonRoles(i);
  assert.match(i.trace.reponses[0].content, /administrateurs/);
  assert.strictEqual(i.trace.mises.length, 0);
});

test("écran admin : avertit d'un rôle que je ne peux pas attribuer", async () => {
  const g = serveur([role("r1")]); // r2 a été supprimé du serveur
  magasin.config = { roleChannelID: "C1", roleChannelName: "roles" };
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [categorieJeux()] });
  const vue = await vueSalonRoles(g);
  const avertissement = vue.embeds[0].toJSON().fields.find((c) => c.name.includes("À vérifier"));
  assert.ok(avertissement, "pas d'avertissement affiché");
  assert.match(avertissement.value, /Apex/);
  assert.match(avertissement.value, /n'existe plus/);
});

// Publication du panneau

test("publication : un seul panneau, édité au lieu d'être reposté", async () => {
  const canal = salon("C1", "roles", [{ id: "legacy", components: [{ components: [{ customId: "Role_Menu" }] }] }]);
  const g = serveur([role("r1"), role("r2")], [canal]);
  magasin.config = { roleChannelID: "C1", roleChannelName: "roles" };
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [categorieJeux()] });

  const premiere = interaction({ guild: g, customId: "ROLECHANNEL_PUBLIER" });
  await gererSalonRoles(premiere);
  assert.strictEqual(canal.envois, 1, "le panneau n'a pas été envoyé");
  assert.strictEqual(canal.suppressions, 1, "l'ancien menu Role_Menu n'a pas été retiré");
  const idPanneau = magasin.menus.panneauMessageID;
  assert.ok(idPanneau, "identifiant du panneau non enregistré");
  assert.strictEqual(magasin.menus.panneauAJour, true);

  const seconde = interaction({ guild: g, customId: "ROLECHANNEL_PUBLIER" });
  await gererSalonRoles(seconde);
  assert.strictEqual(canal.envois, 1, "le panneau a été reposté au lieu d'être édité");
  assert.strictEqual(canal.editions, 1, "le panneau n'a pas été édité");
  assert.strictEqual(magasin.menus.panneauMessageID, idPanneau);
  assert.ok(seconde.trace.editions[0].embeds[0].data.description.includes("Panneau publié dans #roles"));
});

test("changer de salon : l'ancien panneau est supprimé", async () => {
  const ancien = salon("C0", "ancien", [{ id: "pan0", components: [{ components: [{ customId: "ROLEPANEL_OUVRIR" }] }] }]);
  const nouveau = salon("C1", "nouveau");
  const g = serveur([], [ancien, nouveau]);
  magasin.config = { roleChannelID: "C0", roleChannelName: "ancien" };
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [], panneauChannelID: "C0", panneauMessageID: "pan0", panneauAJour: true });

  const choix = interaction({ guild: g, customId: "ROLECHANNEL_SALON_SELECT", values: ["C1"] });
  await gererSalonRoles(choix);
  assert.strictEqual(ancien.suppressions, 1, "l'ancien panneau n'a pas été supprimé");
  assert.strictEqual(magasin.menus.panneauMessageID, null);
  assert.strictEqual(magasin.config.roleChannelID, "C1");
  assert.ok(choix.trace.editions[0].embeds[0].data.description.includes("Salon défini : #nouveau"));
});

test("réinitialisation : panneau, rôles et salon oubliés", async () => {
  const canal = salon("C1", "roles", [{ id: "pan", components: [{ components: [{ customId: "ROLEPANEL_OUVRIR" }] }] }]);
  const g = serveur([], [canal]);
  magasin.config = { roleChannelID: "C1", roleChannelName: "roles" };
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [categorieJeux()], panneauChannelID: "C1", panneauMessageID: "pan", panneauAJour: true });

  await gererSalonRoles(interaction({ guild: g, customId: "ROLECHANNEL_RESET_OUI" }));
  assert.strictEqual(canal.suppressions, 1);
  assert.strictEqual(magasin.menus, null);
  assert.strictEqual(magasin.config.roleChannelID, null);
});

// Côté membres

test("membre : cocher ajoute, décocher retire, valeur falsifiée ignorée", async () => {
  const moiMembre = membre("u1", ["r1"]);
  const g = serveur([role("r1"), role("r2"), role("r9")], [], new Map([["u1", moiMembre]]));
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [categorieJeux()] });

  const ouverture = interaction({ guild: g, customId: "ROLEPANEL_OUVRIR", utilisateur: "u1" });
  await gererSalonRoles(ouverture);
  assert.strictEqual(ouverture.trace.reponses[0].components.length, 1, "un seul menu attendu");

  // r9 existe sur le serveur mais n'est pas dans la catégorie : la valeur est ignorée
  const choix = interaction({ guild: g, customId: "ROLEPANEL_CAT|cat-jeux", values: ["r2", "r9"], utilisateur: "u1" });
  await gererSalonRoles(choix);
  assert.ok(moiMembre.roles.cache.has("r2"), "Apex non ajouté");
  assert.ok(!moiMembre.roles.cache.has("r1"), "Valorant non retiré");
  assert.ok(!moiMembre.roles.cache.has("r9"), "rôle hors catégorie attribué");
  assert.ok(choix.trace.editions[0].content.includes("Ajouté : Apex"));
  assert.ok(choix.trace.editions[0].content.includes("Retiré : Valorant"));
});

test("ancien menu public : un rôle retiré du panneau n'est plus attribué", async () => {
  const moiMembre = membre("u1", []);
  const g = serveur([role("r1"), role("r9")], [], new Map([["u1", moiMembre]]));
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [categorieJeux()] });

  const refuse = interaction({ guild: g, customId: "Role_Menu", values: ["r9"], utilisateur: "u1" });
  await gererSalonRoles(refuse);
  assert.match(refuse.trace.reponses[0].content, /plus proposé/);
  assert.ok(!moiMembre.roles.cache.has("r9"));

  const accepte = interaction({ guild: g, customId: "Role_Menu", values: ["r1"], utilisateur: "u1" });
  await gererSalonRoles(accepte);
  assert.ok(moiMembre.roles.cache.has("r1"), "le rôle configuré n'a pas été donné");
});

// Ajout, modification, retrait (administrateurs)

test("ajout d'un rôle : refus des pouvoirs sensibles, puis ajout avec emoji et catégorie", async () => {
  const g = serveur([role("r1"), role("danger", { permissions: PermissionFlagsBits.ManageGuild })]);
  magasin.config = { roleChannelID: "C1", roleChannelName: "roles" };
  magasin.menus = null;

  const refus = interaction({ guild: g, customId: "ROLECHANNEL_ROLE|ajout", values: ["danger"] });
  await gererSalonRoles(refus);
  assert.ok(refus.trace.mises[0].embeds[0].data.description.includes("pouvoirs sensibles"));
  assert.strictEqual(refus.trace.modale, null);

  const ouvert = interaction({ guild: g, customId: "ROLECHANNEL_ROLE|ajout", values: ["r1"] });
  await gererSalonRoles(ouvert);
  assert.strictEqual(ouvert.trace.modale.toJSON().custom_id, "ROLECHANNEL_MODAL|ajout|r1");

  const saisie = interaction({
    guild: g,
    customId: "ROLECHANNEL_MODAL|ajout|r1",
    champs: { libelle: "Valorant", emoji: "🎮", description: "Compétitif", categorie: "Jeux" },
  });
  await gererSalonRoles(saisie);
  const entree = magasin.menus.menus[0].roles[0];
  assert.strictEqual(magasin.menus.menus[0].menuName, "Jeux");
  assert.deepStrictEqual(
    { roleId: entree.roleId, emoji: entree.emoji, displayName: entree.displayName, description: entree.description },
    { roleId: "r1", emoji: "🎮", displayName: "Valorant", description: "Compétitif" },
  );
  assert.strictEqual(magasin.menus.panneauAJour, false);
  assert.ok(saisie.trace.mises[0].embeds[0].data.description.includes("ajouté dans « Jeux »"));
});

test("modification : le rôle change de catégorie, la catégorie vide disparaît", async () => {
  const g = serveur([role("r1"), role("r2")]);
  magasin.menus = nouveauDocument({
    serverID: "S1",
    menus: [{ _id: "c1", menuName: "Jeux", roles: [{ _id: "x1", roleName: "Valorant", roleId: "r1", displayName: "Valorant", emoji: null, description: null }] }],
  });

  const edition = interaction({
    guild: g,
    customId: "ROLECHANNEL_MODAL|edition|r1",
    champs: { libelle: "Valorant", emoji: "", description: "", categorie: "Tir" },
  });
  await gererSalonRoles(edition);
  assert.strictEqual(magasin.menus.menus.length, 1, "l'ancienne catégorie vide n'a pas disparu");
  assert.strictEqual(magasin.menus.menus[0].menuName, "Tir");
  assert.strictEqual(magasin.menus.menus[0].roles[0].roleId, "r1");
});

test("retrait : le rôle sort du panneau, la catégorie vide disparaît", async () => {
  const g = serveur([role("r1")]);
  magasin.menus = nouveauDocument({ serverID: "S1", menus: [{ _id: "c2", menuName: "Tir", roles: [{ roleId: "r1", roleName: "Valorant", displayName: "Valorant" }] }] });

  const retrait = interaction({ guild: g, customId: "ROLECHANNEL_ROLES|retirer|c2", values: ["r1"] });
  await gererSalonRoles(retrait);
  assert.strictEqual(magasin.menus.menus.length, 0);
  assert.ok(retrait.trace.mises[0].embeds[0].data.description.includes("1 rôle(s) retiré"));
});

test("modification : une catégorie pleine refuse le rôle, rien n'est enregistré", async () => {
  const g = serveur([role("r1")]);
  const pleine = Array.from({ length: 25 }, (_, i) => ({ roleId: `p${i}`, roleName: `P${i}`, displayName: `P${i}` }));
  magasin.menus = nouveauDocument({
    serverID: "S1",
    menus: [
      { _id: "a", menuName: "Jeux", roles: [{ roleId: "r1", roleName: "Valorant", displayName: "Valorant" }] },
      { _id: "b", menuName: "Pleine", roles: pleine },
    ],
  });
  const edition = interaction({
    guild: g,
    customId: "ROLECHANNEL_MODAL|edition|r1",
    champs: { libelle: "Valorant", categorie: "Pleine" },
  });
  await gererSalonRoles(edition);
  assert.ok(edition.trace.mises[0].embeds[0].data.description.includes("pleine"));
  assert.strictEqual(magasin.menus.menus.length, 2, "la modification a été enregistrée malgré le refus");
  assert.strictEqual(magasin.menus.menus[0].roles[0].roleId, "r1");
});

test("navigation admin : chaque écran s'affiche, du choix de catégorie à la fenêtre de modification", async () => {
  const g = serveur([role("r1"), role("r2")], [salon("C1", "roles")]);
  magasin.config = { roleChannelID: "C1", roleChannelName: "roles" };
  magasin.menus = nouveauDocument({
    serverID: "S1",
    menus: [categorieJeux(), { _id: "cat-tir", menuName: "Tir", roles: [{ roleId: "r2", roleName: "Apex", displayName: "Apex" }] }],
  });
  const titre = (i) => i.trace.mises[0].embeds[0].data.title;
  const ecrans = [
    ["ROLECHANNEL_ACCUEIL", "`丨𝐂onfiguration 𝐑ôles 𝐌enu丨`"],
    ["ROLECHANNEL_AJOUTER", "➕ Ajouter un rôle"],
    ["ROLECHANNEL_MODIFIER", "✏️ Modifier un rôle"],
    ["ROLECHANNEL_RETIRER", "🗑️ Retirer des rôles du panneau"],
    ["ROLECHANNEL_SALON", "📍 Salon des rôles"],
    ["ROLECHANNEL_RESET", "❌ Réinitialiser le salon des rôles ?"],
  ];
  for (const [customId, attendu] of ecrans) {
    const i = interaction({ guild: g, customId });
    await gererSalonRoles(i);
    assert.strictEqual(titre(i), attendu, `écran ${customId}`);
  }

  const categorie = interaction({ guild: g, customId: "ROLECHANNEL_CAT|modifier", values: ["cat-jeux"] });
  await gererSalonRoles(categorie);
  assert.strictEqual(titre(categorie), "✏️ Modifier un rôle");

  const roleChoisi = interaction({ guild: g, customId: "ROLECHANNEL_ROLES|modifier|cat-jeux", values: ["r1"] });
  await gererSalonRoles(roleChoisi);
  assert.strictEqual(roleChoisi.trace.modale.toJSON().custom_id, "ROLECHANNEL_MODAL|edition|r1");
});

async function executerTests() {
  let echecs = 0;
  for (const { nom, fonction } of tests) {
    magasin.config = null;
    magasin.menus = null;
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
