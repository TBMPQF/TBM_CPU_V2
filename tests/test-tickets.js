"use strict";
// Tests des tickets : un ticket par membre (sujet du salon, pseudo changé, anciens tickets sans sujet),
// transcript dans les logs avant la suppression, prise en charge par le staff, blocage qui garde la prise en charge.
// Lancement : node tests/test-tickets.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes des modèles sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const path = require("path");
const Module = require("module");
const { ButtonStyle, MessageFlags, PermissionsBitField } = require("discord.js");

const RACINE = path.join(__dirname, "..");

// config.json est généré au démarrage du conteneur : une requête vers config reçoit le faux avant tout chargement.
const CONFIG = path.join(RACINE, "config.json");
const CONFIG_SANS_EXTENSION = path.join(RACINE, "config");
const resolutionOriginale = Module._resolveFilename;
Module._resolveFilename = function (requete, parent, ...reste) {
  if (parent?.filename && path.resolve(path.dirname(parent.filename), requete) === CONFIG_SANS_EXTENSION) return CONFIG;
  return resolutionOriginale.call(this, requete, parent, ...reste);
};
require.cache[CONFIG] = {
  id: CONFIG, filename: CONFIG, loaded: true, exports: { mongourl: "mongodb://test" },
  children: [], paths: [],
};
require("mongoose").connect = async () => {};

const ServerConfig = require(path.join(RACINE, "models", "serverConfig.js"));
const tickets = require(path.join(RACINE, "utils", "tickets.js"));

const ID_SERVEUR = "100000000000000001";
const ID_CATEGORIE = "100000000000000003";
const ID_AUTRE_CATEGORIE = "100000000000000004";
const ID_ROLE_ADMIN = "100000000000000005";
const ID_SALON_LOGS = "100000000000000006";
const ID_BEN = "100000000000000010";
const ID_BENJAMIN = "100000000000000011";
const ID_LEO = "100000000000000012";
const ID_RENOMME = "100000000000000013";
const ID_STAFF = "100000000000000020";

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

async function avecFaux(remplacements, fonction) {
  const originaux = remplacements.map(([objet, methode]) => [objet, methode, objet[methode]]);
  for (const [objet, methode, faux] of remplacements) objet[methode] = faux;
  try {
    return await fonction();
  } finally {
    for (const [objet, methode, original] of originaux) objet[methode] = original;
  }
}

// La configuration du serveur, lue par les actions des tickets.
function avecConfig(config, fonction) {
  return avecFaux([[ServerConfig, "findOne", async () => config]], fonction);
}

// Nom d'un salon de ticket, tel que le bot le crée.
function nomTicket(pseudo) {
  return `🎫丨${tickets.MARQUEUR_TICKET}${pseudo}`;
}

// Un membre tel que discord.js le donne : identifiant, pseudo, nom affiché et mention.
function membre(id, username, displayName = username) {
  return { id, username, displayName, toString: () => `<@${id}>` };
}

// Un salon : ses envois, suppressions et modifications de droits sont notés.
function salonFactice({ id = "salon", name = "", parentId = ID_CATEGORIE, topic = null, messages = null } = {}) {
  const salon = {
    id,
    name,
    parentId,
    topic,
    guild: null,
    envois: [],
    suppressions: [],
    modifications: [],
    permissionOverwrites: {
      cache: new Map(),
      edit: async (idMembre, permissions) => {
        salon.modifications.push([idMembre, permissions]);
      },
    },
    send: async (contenu) => {
      salon.envois.push(contenu);
      return contenu;
    },
    delete: async (raison) => {
      salon.suppressions.push(raison);
    },
    messages: messages ?? { fetch: async () => new Map() },
  };
  return salon;
}

// Le serveur : cache des salons et création de salons, comme discord.js.
function serveurFactice(salons = []) {
  const liste = [...salons];
  const creations = [];
  const serveur = {
    id: ID_SERVEUR,
    name: "Serveur test",
    roles: { everyone: { id: ID_SERVEUR } },
    creations,
    channels: {
      cache: {
        find: (condition) => liste.find(condition),
        get: (id) => liste.find((salon) => salon.id === id),
      },
      create: async (options) => {
        creations.push(options);
        const salon = salonFactice({
          id: `nouveau-${creations.length}`,
          name: options.name,
          parentId: options.parent,
          topic: options.topic,
        });
        salon.guild = serveur;
        liste.push(salon);
        return salon;
      },
    },
  };
  for (const salon of liste) salon.guild = serveur;
  return serveur;
}

// Un serveur avec son salon des logs, et les salons donnés.
function serveurAvecLogs(salons = []) {
  const journal = salonFactice({ id: ID_SALON_LOGS, name: "logs-bot" });
  const serveur = serveurFactice([journal, ...salons]);
  return { serveur, journal };
}

// Un salon de ticket avec des messages « m1 » (le plus ancien) à « mTOTAL » (le plus récent), lus par pages.
function salonAvecMessages(total, { nom = nomTicket("benjamin"), topic = tickets.ticketTopic(ID_BENJAMIN) } = {}) {
  const tous = Array.from({ length: total }, (_, index) => ({
    id: String(index + 1),
    createdTimestamp: Date.parse("2026-12-10T10:00:00Z") + index * 1000,
    author: membre(ID_BEN, "ben"),
    content: `m${index + 1}`,
    attachments: new Map(),
    embeds: [],
  }));
  const lectures = [];
  const salon = salonFactice({
    id: "ticket-messages",
    name: nom,
    topic,
    messages: {
      fetch: async (options) => {
        lectures.push(options);
        const fin = options.before ? tous.findIndex((message) => message.id === options.before) : tous.length;
        const debut = Math.max(0, fin - options.limit);
        return new Map(tous.slice(debut, fin).reverse().map((message) => [message.id, message]));
      },
    },
  });
  salon.lectures = lectures;
  return salon;
}

// Le transcript écrit dans le premier envoi des logs.
function transcriptEnvoye(journal) {
  return journal.envois[0].files[0].attachment.toString("utf8");
}

// Une interaction : réponses, mises à jour et droits du membre.
function interactionFactice({ serveur, canal, utilisateur, staff = false, roles = [], message = null }) {
  const reponses = [];
  const maj = [];
  return {
    guild: serveur,
    channel: canal,
    user: utilisateur,
    member: { displayName: utilisateur.displayName, roles: { cache: new Set(roles) } },
    memberPermissions: { has: (drapeau) => staff && drapeau === PermissionsBitField.Flags.ManageChannels },
    message,
    deferReply: async () => {},
    reply: async (contenu) => {
      reponses.push(contenu);
      return contenu;
    },
    editReply: async (contenu) => {
      reponses.push(contenu);
      return contenu;
    },
    update: async (contenu) => {
      maj.push(contenu);
      return contenu;
    },
    reponses,
    maj,
  };
}

// Le message d'ouverture d'un ticket, tel que l'API le renvoie : boutons en custom_id, auteur mentionné dans l'embed.
function messageTicket({ auteur = ID_BENJAMIN, bloque = false, prise = null } = {}) {
  return {
    embeds: [{ description: `<@${auteur}>\n丨𝐓on dossier va être étudié, __merci d'être patient__.` }],
    components: [tickets.ligneActionsTicket(bloque, prise).toJSON()],
  };
}

// Les boutons de la mise à jour envoyée par l'interaction.
function boutonsDeLaMaj(interaction) {
  return interaction.maj[0].components[0].toJSON().components;
}

// ---------------------------------------------------------------------------
// Un ticket par membre
// ---------------------------------------------------------------------------

test("trouverTicketOuvert : le ticket est retrouvé par l'identifiant du membre, dans sa catégorie", () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const serveur = serveurFactice([ticket]);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_BENJAMIN, "benjamin")), ticket);
});

test("« ben » n'est pas bloqué par le ticket de « benjamin » (sujet du salon)", () => {
  const serveur = serveurFactice([salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) })]);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_BEN, "ben")), null);
});

test("« ben » n'est pas bloqué par un ancien ticket de « benjamin » (sans sujet), et « benjamin » retrouve le sien", () => {
  const serveur = serveurFactice([salonFactice({ id: "ancien", name: nomTicket("benjamin") })]);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_BEN, "ben")), null);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_BENJAMIN, "benjamin")).id, "ancien");
});

test("pseudo changé : le ticket ouvert reste retrouvé", () => {
  const serveur = serveurFactice([salonFactice({ id: "ticket-renomme", name: nomTicket("ancien-pseudo"), topic: tickets.ticketTopic(ID_RENOMME) })]);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_RENOMME, "nouveau-pseudo")).id, "ticket-renomme");
});

test("un ticket d'une autre catégorie n'est pas compté", () => {
  const serveur = serveurFactice([salonFactice({ id: "ticket-leo", name: nomTicket("leo"), parentId: ID_AUTRE_CATEGORIE, topic: tickets.ticketTopic(ID_LEO) })]);
  assert.strictEqual(tickets.trouverTicketOuvert(serveur, ID_CATEGORIE, membre(ID_LEO, "leo")), null);
});

test("ouvrirTicket : le ticket porte l'identifiant du membre, un second ticket est refusé", async () => {
  const serveur = serveurFactice([]);
  const panneau = salonFactice({ id: "panneau", name: "ouvrir-un-ticket" });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, async () => {
    const premier = interactionFactice({ serveur, canal: panneau, utilisateur: membre(ID_BENJAMIN, "benjamin") });
    await tickets.ouvrirTicket(premier, "question");
    assert.strictEqual(serveur.creations.length, 1);
    assert.strictEqual(serveur.creations[0].topic, tickets.ticketTopic(ID_BENJAMIN));
    assert.strictEqual(serveur.creations[0].parent, ID_CATEGORIE);

    const second = interactionFactice({ serveur, canal: panneau, utilisateur: membre(ID_BENJAMIN, "benjamin") });
    await tickets.ouvrirTicket(second, "question");
    assert.strictEqual(serveur.creations.length, 1);
    assert.ok(second.reponses[0].content.includes("déjà un __ticket__"));
  });
});

test("« ben » peut ouvrir son ticket alors que « benjamin » a déjà le sien", async () => {
  const serveur = serveurFactice([]);
  const panneau = salonFactice({ id: "panneau", name: "ouvrir-un-ticket" });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, async () => {
    await tickets.ouvrirTicket(interactionFactice({ serveur, canal: panneau, utilisateur: membre(ID_BENJAMIN, "benjamin") }), "question");
    await tickets.ouvrirTicket(interactionFactice({ serveur, canal: panneau, utilisateur: membre(ID_BEN, "ben") }), "question");
  });
  assert.deepStrictEqual(
    serveur.creations.map((options) => options.topic),
    [tickets.ticketTopic(ID_BENJAMIN), tickets.ticketTopic(ID_BEN)]
  );
});

// ---------------------------------------------------------------------------
// Transcript
// ---------------------------------------------------------------------------

test("transcript : une ligne par message, dates à l'heure de Paris", () => {
  const texte = tickets.formaterTranscript({
    titre: "Transcript",
    messages: [
      { createdTimestamp: Date.parse("2026-12-10T13:05:00Z"), author: { username: "ben" }, content: "Bonjour", attachments: new Map(), embeds: [] },
      { createdTimestamp: Date.parse("2026-12-10T23:30:00Z"), author: { username: "modo" }, content: "Bonne nuit", attachments: new Map(), embeds: [] },
    ],
  });
  const lignes = texte.split("\n");
  assert.strictEqual(lignes[0], "Transcript");
  assert.strictEqual(lignes[1], "");
  assert.ok(lignes[2].startsWith("[10/12/2026") && lignes[2].endsWith("14:05] ben : Bonjour"), lignes[2]);
  assert.ok(lignes[3].startsWith("[11/12/2026") && lignes[3].endsWith("00:30] modo : Bonne nuit"), lignes[3]);
});

test("transcript : pièces jointes, embeds et messages sans texte", () => {
  const texte = tickets.formaterTranscript({
    titre: "Transcript",
    messages: [
      {
        createdTimestamp: Date.parse("2026-12-10T10:00:00Z"),
        author: { username: "ben" },
        content: "Voilà",
        attachments: new Map([["1", { url: "https://cdn.exemple/capture.png" }]]),
        embeds: [{ title: "Lien" }],
      },
      { createdTimestamp: Date.parse("2026-12-10T10:01:00Z"), author: { username: "ben" }, content: "", attachments: new Map(), embeds: [{ description: "Résumé" }] },
      { createdTimestamp: Date.parse("2026-12-10T10:02:00Z"), author: { username: "ben" }, content: "", attachments: new Map(), embeds: [] },
    ],
  });
  const lignes = texte.split("\n");
  assert.ok(lignes[2].endsWith("ben : Voilà [pièce jointe : https://cdn.exemple/capture.png] [embed : Lien]"), lignes[2]);
  assert.ok(lignes[3].endsWith("ben : [embed : Résumé]"), lignes[3]);
  assert.ok(lignes[4].endsWith("ben : (message vide)"), lignes[4]);
});

test("transcript sans message : seulement le titre", () => {
  assert.strictEqual(tickets.formaterTranscript({ titre: "Titre", messages: [] }), "Titre\n");
});

test("transcript : 250 messages lus en 3 pages, écrits du plus ancien au plus récent", async () => {
  const ticket = salonAvecMessages(250);
  const { journal } = serveurAvecLogs([ticket]);
  await avecConfig({ logChannelID: ID_SALON_LOGS }, () => tickets.fermerTicket(ticket, { raison: "Ticket supprimé" }));
  assert.strictEqual(ticket.lectures.length, 3);
  const texte = transcriptEnvoye(journal);
  const lignes = texte.split("\n");
  assert.ok(lignes.findIndex((ligne) => ligne.endsWith(" : m1")) < lignes.findIndex((ligne) => ligne.endsWith(" : m250")));
  assert.ok(texte.includes("250 message(s)"));
});

test("transcript : au-delà de 1000 messages, seuls les 1000 plus récents sont écrits", async () => {
  const ticket = salonAvecMessages(1200);
  const { journal } = serveurAvecLogs([ticket]);
  await avecConfig({ logChannelID: ID_SALON_LOGS }, () => tickets.fermerTicket(ticket, { raison: "Ticket supprimé" }));
  assert.strictEqual(ticket.lectures.length, 10);
  const texte = transcriptEnvoye(journal);
  const lignes = texte.split("\n");
  assert.ok(lignes.some((ligne) => ligne.endsWith(" : m1200")));
  assert.ok(lignes.some((ligne) => ligne.endsWith(" : m201")));
  assert.ok(!lignes.some((ligne) => ligne.endsWith(" : m200")));
  assert.ok(texte.includes("1000 message(s) (limité aux 1000 derniers)"));
});

// ---------------------------------------------------------------------------
// Fermeture
// ---------------------------------------------------------------------------

test("fermerTicket : le transcript part dans les logs avant la suppression du salon", async () => {
  const ordre = [];
  const ticket = salonAvecMessages(2);
  const { journal } = serveurAvecLogs([ticket]);
  ticket.delete = async (raison) => {
    ordre.push(`suppression : ${raison}`);
  };
  journal.send = async (envoi) => {
    ordre.push("envoi dans les logs");
    journal.envois.push(envoi);
    return envoi;
  };
  await avecConfig({ logChannelID: ID_SALON_LOGS }, () =>
    tickets.fermerTicket(ticket, { par: membre(ID_STAFF, "modo", "Modo Dupont"), raison: "Ticket supprimé" })
  );
  assert.deepStrictEqual(ordre, ["envoi dans les logs", "suppression : Ticket supprimé"]);
  const texte = transcriptEnvoye(journal);
  assert.ok(texte.includes(`Auteur : ${ID_BENJAMIN}`));
  assert.ok(texte.includes("Fermé par modo : Ticket supprimé"));
  assert.ok(texte.includes("2 message(s)"));
  assert.ok(journal.envois[0].files[0].name.endsWith(".txt"));
});

test("fermeture automatique : le transcript indique qu'aucun membre n'a fermé le ticket", async () => {
  const ticket = salonAvecMessages(1);
  const { journal } = serveurAvecLogs([ticket]);
  await avecConfig({ logChannelID: ID_SALON_LOGS }, () =>
    tickets.fermerTicket(ticket, { raison: "Ticket inactif : fermé automatiquement" })
  );
  assert.ok(transcriptEnvoye(journal).includes("Fermé automatiquement : Ticket inactif : fermé automatiquement"));
});

test("fermerTicket sans salon des logs : rien n'est lu ni envoyé, le salon est tout de même supprimé", async () => {
  const ticket = salonAvecMessages(3);
  const { journal } = serveurAvecLogs([ticket]);
  await avecConfig({ logChannelID: null }, () => tickets.fermerTicket(ticket, { raison: "Ticket inactif : fermé automatiquement" }));
  assert.strictEqual(ticket.lectures.length, 0);
  assert.strictEqual(journal.envois.length, 0);
  assert.deepStrictEqual(ticket.suppressions, ["Ticket inactif : fermé automatiquement"]);
});

test("fermerTicket : un envoi en échec n'empêche pas la suppression du salon", async () => {
  const ticket = salonAvecMessages(2);
  const { journal } = serveurAvecLogs([ticket]);
  journal.send = async () => {
    throw new Error("Missing Permissions");
  };
  const erreurs = [];
  const original = console.error;
  console.error = (...args) => erreurs.push(args.map(String).join(" "));
  try {
    await avecConfig({ logChannelID: ID_SALON_LOGS }, () => tickets.fermerTicket(ticket, { raison: "Ticket supprimé" }));
  } finally {
    console.error = original;
  }
  assert.deepStrictEqual(ticket.suppressions, ["Ticket supprimé"]);
  assert.ok(erreurs.some((texte) => texte.includes("[TICKETS] Transcript impossible")), erreurs.join("\n"));
});

// ---------------------------------------------------------------------------
// Prise en charge et blocage
// ---------------------------------------------------------------------------

test("prise en charge : le bouton affiche le nom du staff, désactivé, et le ticket l'annonce", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_STAFF, "modo", "Modo Dupont"),
    staff: true,
    message: messageTicket(),
  });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, () => tickets.prendreEnCharge(interaction));
  const prise = boutonsDeLaMaj(interaction).find((bouton) => bouton.custom_id.startsWith("TICKET_CLAIMED_"));
  assert.strictEqual(prise.custom_id, `TICKET_CLAIMED_${ID_STAFF}`);
  assert.strictEqual(prise.label, "Pris en charge par Modo Dupont");
  assert.strictEqual(prise.disabled, true);
  assert.strictEqual(ticket.envois.at(-1), `🙋丨<@${ID_STAFF}> s'occupe de ce ticket.`);
});

test("prise en charge : le staff qui a le rôle administrateur des tickets est accepté", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_STAFF, "modo", "Modo Dupont"),
    roles: [ID_ROLE_ADMIN],
    message: messageTicket(),
  });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, () => tickets.prendreEnCharge(interaction));
  assert.strictEqual(interaction.reponses.length, 0);
  assert.ok(boutonsDeLaMaj(interaction).some((bouton) => bouton.custom_id === `TICKET_CLAIMED_${ID_STAFF}`));
});

test("prise en charge : un membre sans droit de staff ne peut pas prendre le ticket", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_BENJAMIN, "benjamin"),
    message: messageTicket(),
  });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, () => tickets.prendreEnCharge(interaction));
  assert.strictEqual(interaction.maj.length, 0);
  assert.strictEqual(ticket.envois.length, 0);
  assert.ok(interaction.reponses[0].content.includes("Seul le staff"));
  assert.strictEqual(interaction.reponses[0].flags, MessageFlags.Ephemeral);
});

test("prise en charge : un ticket déjà pris ne change pas de mains", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_STAFF, "modo", "Modo Dupont"),
    staff: true,
    message: messageTicket({ prise: { id: ID_LEO, nom: "Léo" } }),
  });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, () => tickets.prendreEnCharge(interaction));
  assert.ok(interaction.reponses[0].content.includes("déjà pris en charge"));
  assert.strictEqual(interaction.maj.length, 0);
  assert.strictEqual(ticket.envois.length, 0);
});

test("prise en charge : un ticket bloqué reste bloqué", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_STAFF, "modo", "Modo Dupont"),
    staff: true,
    message: messageTicket({ bloque: true }),
  });
  await avecConfig({ ticketAdminRoleID: ID_ROLE_ADMIN }, () => tickets.prendreEnCharge(interaction));
  const boutons = boutonsDeLaMaj(interaction);
  assert.strictEqual(boutons.find((bouton) => bouton.custom_id === "TICKET_LOCK").label, "Débloquer le ticket");
  assert.ok(boutons.some((bouton) => bouton.custom_id === `TICKET_CLAIMED_${ID_STAFF}`));
});

test("bloquer le ticket : la prise en charge reste affichée", async () => {
  const ticket = salonFactice({ id: "ticket-benjamin", name: nomTicket("benjamin"), topic: tickets.ticketTopic(ID_BENJAMIN) });
  const interaction = interactionFactice({
    serveur: serveurFactice([ticket]),
    canal: ticket,
    utilisateur: membre(ID_STAFF, "modo", "Modo Dupont"),
    staff: true,
    message: messageTicket({ prise: { id: ID_STAFF, nom: "Modo Dupont" } }),
  });
  await avecConfig({}, () => tickets.basculerBlocage(interaction));
  assert.deepStrictEqual(ticket.modifications, [[ID_BENJAMIN, { SendMessages: false }]]);
  const boutons = boutonsDeLaMaj(interaction);
  assert.strictEqual(boutons.find((bouton) => bouton.custom_id === "TICKET_LOCK").label, "Débloquer le ticket");
  const prise = boutons.find((bouton) => bouton.custom_id === `TICKET_CLAIMED_${ID_STAFF}`);
  assert.strictEqual(prise.label, "Pris en charge par Modo Dupont");
  assert.strictEqual(prise.disabled, true);
});

// ---------------------------------------------------------------------------
// Boutons et lecture des messages
// ---------------------------------------------------------------------------

test("bouton « Je m'en occupe » : actif tant que le ticket est libre", () => {
  const prise = tickets.ligneActionsTicket(false).toJSON().components.find((bouton) => bouton.custom_id === "TICKET_CLAIM");
  assert.strictEqual(prise.label, "Je m'en occupe");
  assert.strictEqual(prise.style, ButtonStyle.Primary);
  assert.ok(!prise.disabled);
});

test("bouton pris : désactivé, nom affiché, verrou inchangé", () => {
  const boutons = tickets.ligneActionsTicket(true, { id: ID_STAFF, nom: "Modo Dupont" }).toJSON().components;
  const prise = boutons.find((bouton) => bouton.custom_id === `TICKET_CLAIMED_${ID_STAFF}`);
  assert.strictEqual(prise.label, "Pris en charge par Modo Dupont");
  assert.strictEqual(prise.disabled, true);
  assert.strictEqual(prise.style, ButtonStyle.Success);
  assert.strictEqual(boutons.some((bouton) => bouton.custom_id === "TICKET_CLAIM"), false);
  assert.strictEqual(boutons.find((bouton) => bouton.custom_id === "TICKET_LOCK").label, "Débloquer le ticket");
});

test("priseDuMessage et estBloque lisent les deux formes de message : discord.js (customId) et API (custom_id)", () => {
  const deDiscordJs = {
    components: [
      {
        components: [
          { customId: `TICKET_CLAIMED_${ID_LEO}`, label: "Pris en charge par Léo" },
          { customId: "TICKET_LOCK", label: "Débloquer le ticket" },
        ],
      },
    ],
  };
  assert.deepStrictEqual(tickets.priseDuMessage(deDiscordJs), { id: ID_LEO, nom: "Léo" });
  assert.strictEqual(tickets.estBloque(deDiscordJs), true);

  const deLApi = messageTicket({ bloque: true, prise: { id: ID_LEO, nom: "Léo" } });
  assert.deepStrictEqual(tickets.priseDuMessage(deLApi), { id: ID_LEO, nom: "Léo" });
  assert.strictEqual(tickets.estBloque(deLApi), true);
});

test("message sans prise en charge ni blocage : aucune prise, ticket non bloqué", () => {
  assert.strictEqual(tickets.priseDuMessage(messageTicket()), null);
  assert.strictEqual(tickets.estBloque(messageTicket()), false);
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
