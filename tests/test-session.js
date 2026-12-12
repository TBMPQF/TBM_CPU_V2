"use strict";
// Tests des sessions planifiées (LFG) : date en heure de Paris (été comme hiver), places, réponses « Je viens » /
// « Peut-être » / « Quitter » avec limite de places, annulation, création, rappel 15 minutes avant et clôture.
// Lancement : node tests/test-session.js (depuis la racine du dépôt).
// Aucun réseau ni base : config.json est remplacé, et les méthodes du modèle sont remplacées par des faux pendant chaque test.
const assert = require("assert");
const fs = require("fs");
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

const SessionPlanifiee = require(path.join(RACINE, "models", "sessionPlanifiee.js"));
const { lireQuand } = require(path.join(RACINE, "utils", "quand.js"));
const utilsSession = require(path.join(RACINE, "utils", "session.js"));
const interactionsSession = require(path.join(RACINE, "interactions", "session.js"));
const commandeSession = require(path.join(RACINE, "commands", "animation", "session.js"));

const ID_SERVEUR = "100000000000000001";
const ID_SALON = "100000000000000002";
const ID_MESSAGE = "100000000000000003";
const ID_ORGANISATEUR = "100000000000000010";
const ID_INSCRIT = "100000000000000011";
const ID_AUTRE = "100000000000000012";
const ID_MODO = "100000000000000013";
// Vendredi 11 décembre 2026, 11 h à Paris.
const MAINTENANT = Date.parse("2026-12-11T10:00:00Z");
const MINUTE = 60 * 1000;
const HEURE = 60 * MINUTE;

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

function membre(id, username) {
  return { id, username, displayName: username, toString: () => `<@${id}>` };
}

// Une session telle que stockée en base. Par défaut elle commence dans deux heures.
function sessionFactice(surcharge = {}) {
  return {
    _id: "session-1",
    messageId: ID_MESSAGE,
    channelId: ID_SALON,
    guildId: ID_SERVEUR,
    organisateurId: ID_ORGANISATEUR,
    titre: "Ranked",
    precisions: "Vocal Discord",
    debut: new Date(Date.now() + 2 * HEURE),
    places: 5,
    viens: [],
    peutEtre: [],
    rappelEnvoye: false,
    termine: false,
    annulee: false,
    ...surcharge,
  };
}

// Un message publié : ses modifications et sa suppression sont notées.
function messageFactice(id = ID_MESSAGE) {
  const message = {
    id,
    editions: [],
    supprime: false,
    edit: async (contenu) => {
      message.editions.push(contenu);
      return message;
    },
    delete: async () => {
      message.supprime = true;
    },
  };
  return message;
}

// Un salon : ses envois sont notés, et les messages publiés se retrouvent par identifiant.
function salonFactice() {
  const salon = {
    id: ID_SALON,
    envois: [],
    messagesPresents: new Map(),
    toString: () => `<#${ID_SALON}>`,
    messages: { fetch: async (identifiant) => salon.messagesPresents.get(identifiant) ?? null },
    send: async (contenu) => {
      salon.envois.push(contenu);
      const message = messageFactice(ID_MESSAGE);
      salon.messagesPresents.set(ID_MESSAGE, message);
      return message;
    },
  };
  return salon;
}

// Le bot : le cache des salons suffit aux rappels.
function botFactice(salon) {
  return { channels: { cache: new Map([[ID_SALON, salon]]), fetch: async () => null } };
}

// Une interaction : réponses, mises à jour, messages de suivi et droits du membre.
function interactionFactice({ customId = "", utilisateur = membre(ID_INSCRIT, "inscrit"), champs = {}, staff = false, canal = null } = {}) {
  const interaction = {
    customId,
    guildId: ID_SERVEUR,
    user: utilisateur,
    channel: canal,
    message: { id: ID_MESSAGE },
    memberPermissions: { has: (drapeau) => staff && drapeau === PermissionsBitField.Flags.ManageMessages },
    fields: {
      getTextInputValue: (identifiant) => {
        if (!(identifiant in champs)) throw new Error(`champ absent : ${identifiant}`);
        return champs[identifiant];
      },
    },
    deferred: false,
    replied: false,
    reponses: [],
    maj: [],
    suivis: [],
    deferReply: async () => {
      interaction.deferred = true;
    },
    reply: async (contenu) => {
      interaction.replied = true;
      interaction.reponses.push(contenu);
    },
    editReply: async (contenu) => {
      interaction.reponses.push(contenu);
    },
    followUp: async (contenu) => {
      interaction.suivis.push(contenu);
    },
    update: async (contenu) => {
      interaction.maj.push(contenu);
    },
    showModal: async (fenetre) => {
      interaction.reponses.push({ modal: fenetre });
    },
  };
  return interaction;
}

// ---------------------------------------------------------------------------
// Date, places
// ---------------------------------------------------------------------------

test("lireQuand : « ce soir », « demain » et l'heure seule se lisent à l'heure de Paris", () => {
  assert.strictEqual(lireQuand("ce soir 21h", MAINTENANT).debut.toISOString(), "2026-12-11T20:00:00.000Z");
  assert.strictEqual(lireQuand("demain 20h30", MAINTENANT).debut.toISOString(), "2026-12-12T19:30:00.000Z");
  assert.strictEqual(lireQuand("21:00", MAINTENANT).debut.toISOString(), "2026-12-11T20:00:00.000Z");
});

test("lireQuand : « 12/12 21:00 » et « 12/12/2026 21h30 »", () => {
  assert.strictEqual(lireQuand("12/12 21:00", MAINTENANT).debut.toISOString(), "2026-12-12T20:00:00.000Z");
  assert.strictEqual(lireQuand("12/12/2026 21h30", MAINTENANT).debut.toISOString(), "2026-12-12T20:30:00.000Z");
});

test("lireQuand : l'heure d'été est prise en compte (UTC+2 en juillet)", () => {
  const juillet = Date.parse("2026-07-01T10:00:00Z");
  assert.strictEqual(lireQuand("15/07 21:00", juillet).debut.toISOString(), "2026-07-15T19:00:00.000Z");
});

test("lireQuand : une heure déjà passée est refusée", () => {
  const passe = Date.parse("2026-12-11T21:30:00Z"); // 22 h 30 à Paris
  assert.ok(lireQuand("21h", passe).erreur.includes("déjà passée"));
  assert.ok(lireQuand("ce soir 21h", passe).erreur.includes("déjà passée"));
});

test("lireQuand : saisies invalides, dates inexistantes et au-delà de 60 jours", () => {
  for (const saisie of ["bientôt", "", "31/02 20:00", "12/12 25:00", "12/12/2026 21h61"]) {
    assert.ok(lireQuand(saisie, MAINTENANT).erreur, `« ${saisie} » devrait être refusée`);
  }
  assert.ok(lireQuand("15/03/2027 21:00", MAINTENANT).erreur.includes("60 jours"));
});

test("lirePlaces : vide = sans limite, sinon de 2 à 99", () => {
  assert.deepStrictEqual(utilsSession.lirePlaces(""), { places: null });
  assert.deepStrictEqual(utilsSession.lirePlaces(" 5 "), { places: 5 });
  assert.deepStrictEqual(utilsSession.lirePlaces("2"), { places: 2 });
  assert.deepStrictEqual(utilsSession.lirePlaces("99"), { places: 99 });
  for (const saisie of ["1", "100", "cinq", "-2"]) {
    assert.strictEqual(utilsSession.lirePlaces(saisie), null, saisie);
  }
});

// ---------------------------------------------------------------------------
// Affichage
// ---------------------------------------------------------------------------

test("embed : titre, horodatage Discord, places et inscrits", () => {
  const debut = new Date("2026-12-11T20:00:00Z");
  const embed = utilsSession.embedSession(sessionFactice({ debut, places: 5, viens: [ID_INSCRIT], peutEtre: [ID_AUTRE] })).toJSON();
  assert.ok(embed.title.includes("ession planifiée"), embed.title);
  const champs = Object.fromEntries(embed.fields.map((champ) => [champ.name, champ.value]));
  const unix = Math.floor(debut.getTime() / 1000);
  assert.ok(champs.Quand.includes(`<t:${unix}:f>`) && champs.Quand.includes(`<t:${unix}:R>`), champs.Quand);
  assert.strictEqual(champs.Places, "1 / 5");
  assert.strictEqual(champs["Je viens (1)"], `<@${ID_INSCRIT}>`);
  assert.strictEqual(champs["Peut-être (1)"], `<@${ID_AUTRE}>`);
});

test("liste des inscrits : tronquée au-delà de la limite d'un champ, sans perdre le compte", () => {
  const ids = Array.from({ length: 99 }, (_, indice) => `1000000000000000${String(indice).padStart(2, "0")}`);
  const texte = utilsSession.listeMentions(ids);
  assert.ok(texte.length <= 1024, `longueur ${texte.length}`);
  const reste = texte.match(/… et (\d+) autre\(s\)$/);
  assert.ok(reste, texte.slice(-40));
  assert.strictEqual(texte.split("<@").length - 1 + Number(reste[1]), 99);
});

test("boutons : actifs pendant la session, tous désactivés une fois close", () => {
  const actifs = utilsSession.composantsSession(sessionFactice()).map((ligne) => ligne.toJSON().components)[0];
  assert.deepStrictEqual(actifs.map((bouton) => bouton.custom_id), [
    "SESSION_REPONSE_viens",
    "SESSION_REPONSE_peut-etre",
    "SESSION_REPONSE_quitter",
    "SESSION_ANNULER",
  ]);
  assert.ok(actifs.every((bouton) => !bouton.disabled));
  assert.strictEqual(actifs[0].style, ButtonStyle.Success);

  const close = utilsSession.composantsSession(sessionFactice({ termine: true })).map((ligne) => ligne.toJSON().components)[0];
  assert.ok(close.every((bouton) => bouton.disabled === true));
});

test("titre : « annulée » après annulation, « terminée » après clôture", () => {
  assert.ok(utilsSession.embedSession(sessionFactice({ annulee: true, termine: true })).toJSON().title.includes("ession annulée"));
  assert.ok(utilsSession.embedSession(sessionFactice({ termine: true })).toJSON().title.includes("ession terminée"));
});

// ---------------------------------------------------------------------------
// Réponses des membres
// ---------------------------------------------------------------------------

test("« Je viens » : inscription, retrait de « Peut-être », place vérifiée dans la mise à jour", async () => {
  const session = sessionFactice({ places: 5, peutEtre: [ID_INSCRIT] });
  const appels = [];
  const interaction = interactionFactice({ customId: "SESSION_REPONSE_viens", utilisateur: membre(ID_INSCRIT, "inscrit") });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre, modification) => {
          appels.push({ filtre, modification });
          return { ...session, viens: [ID_INSCRIT], peutEtre: [] };
        },
      ],
    ],
    () => interactionsSession.repondreSession(interaction)
  );
  assert.deepStrictEqual(appels[0].modification, { $addToSet: { viens: ID_INSCRIT }, $pull: { peutEtre: ID_INSCRIT } });
  assert.strictEqual(appels[0].filtre.termine, false, "une session close ne reçoit plus de réponse");
  assert.ok(Array.isArray(appels[0].filtre.$or), "la place doit être vérifiée dans la mise à jour");
  assert.strictEqual(interaction.maj.length, 1);
  assert.ok(interaction.maj[0].embeds[0].toJSON().fields.some((champ) => champ.name === "Je viens (1)"));
});

// Évalue les conditions de place comme la base : { places: null } ou { $expr: { <opérateur>: [{ $size: "$viens" }, "$places"] } }.
function placeDisponible(conditions, document) {
  const comparaison = { $lt: (a, b) => a < b, $lte: (a, b) => a <= b, $gt: (a, b) => a > b, $gte: (a, b) => a >= b };
  const valeur = (terme) => {
    if (typeof terme === "string") return document[terme.slice(1)];
    if (terme.$size) return document[terme.$size.slice(1)].length;
    return terme;
  };
  return conditions.some((condition) => {
    if ("places" in condition) return condition.places === null && document.places === null;
    const [operateur] = Object.keys(condition.$expr);
    const [gauche, droite] = condition.$expr[operateur];
    return comparaison[operateur](valeur(gauche), valeur(droite));
  });
}

test("« Je viens » : la dernière place se prend, la place suivante est refusée (condition lue comme la base)", async () => {
  const session = sessionFactice({ places: 2, viens: [ID_AUTRE] });
  const filtres = [];
  const interaction = interactionFactice({ customId: "SESSION_REPONSE_viens", utilisateur: membre(ID_INSCRIT, "inscrit") });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre) => {
          filtres.push(filtre);
          return null;
        },
      ],
    ],
    () => interactionsSession.repondreSession(interaction)
  );
  const conditions = filtres[0].$or;
  assert.strictEqual(placeDisponible(conditions, { viens: [ID_AUTRE], places: 2 }), true, "la dernière place doit pouvoir se prendre");
  assert.strictEqual(placeDisponible(conditions, { viens: [ID_AUTRE, ID_MODO], places: 2 }), false, "une place de trop ne doit pas se prendre");
  assert.strictEqual(placeDisponible(conditions, { viens: [], places: null }), true, "sans limite, toujours possible");
});

test("« Je viens » complet : refusé, la session reste inchangée", async () => {
  const session = sessionFactice({ places: 2, viens: [ID_AUTRE, ID_MODO] });
  const interaction = interactionFactice({ customId: "SESSION_REPONSE_viens" });
  let ecritures = 0;
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async () => {
          ecritures += 1;
          return null;
        },
      ],
    ],
    () => interactionsSession.repondreSession(interaction)
  );
  assert.ok(interaction.reponses[0].content.includes("complète"), interaction.reponses[0].content);
  assert.strictEqual(interaction.reponses[0].flags, MessageFlags.Ephemeral);
  assert.strictEqual(interaction.maj.length, 0);
  assert.strictEqual(ecritures, 1);
});

test("« Je viens » sans limite de places : la condition accepte « places: null »", async () => {
  const session = sessionFactice({ places: null });
  const filtres = [];
  const interaction = interactionFactice({ customId: "SESSION_REPONSE_viens" });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre) => {
          filtres.push(filtre);
          return { ...session, viens: [ID_INSCRIT] };
        },
      ],
    ],
    () => interactionsSession.repondreSession(interaction)
  );
  assert.deepStrictEqual(filtres[0].$or[0], { places: null });
  assert.strictEqual(interaction.maj.length, 1);
});

test("« Peut-être » et « Quitter » : les listes sont mises à jour, sans condition de place", async () => {
  const session = sessionFactice({ viens: [ID_INSCRIT] });
  const mises = [];
  const peut = interactionFactice({ customId: "SESSION_REPONSE_peut-etre" });
  const quitter = interactionFactice({ customId: "SESSION_REPONSE_quitter" });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre, modification) => {
          mises.push({ filtre, modification });
          return session;
        },
      ],
    ],
    async () => {
      await interactionsSession.repondreSession(peut);
      await interactionsSession.repondreSession(quitter);
    }
  );
  assert.deepStrictEqual(mises[0].modification, { $addToSet: { peutEtre: ID_INSCRIT }, $pull: { viens: ID_INSCRIT } });
  assert.deepStrictEqual(mises[1].modification, { $pull: { viens: ID_INSCRIT, peutEtre: ID_INSCRIT } });
  assert.strictEqual(mises[0].filtre.$or, undefined);
  assert.strictEqual(peut.maj.length, 1);
  assert.strictEqual(quitter.maj.length, 1);
});

test("session déjà commencée ou close : aucune réponse acceptée", async () => {
  const cas = [
    [sessionFactice({ debut: new Date(Date.now() - MINUTE) }), "a déjà commencé"],
    [sessionFactice({ termine: true }), "terminée"],
  ];
  for (const [session, attendu] of cas) {
    const interaction = interactionFactice({ customId: "SESSION_REPONSE_viens" });
    let ecritures = 0;
    await avecFaux(
      [
        [SessionPlanifiee, "findOne", async () => session],
        [
          SessionPlanifiee,
          "findOneAndUpdate",
          async () => {
            ecritures += 1;
            return null;
          },
        ],
      ],
      () => interactionsSession.repondreSession(interaction)
    );
    assert.ok(interaction.reponses[0].content.includes(attendu), interaction.reponses[0].content);
    assert.strictEqual(ecritures, 0);
  }
});

// ---------------------------------------------------------------------------
// Annulation
// ---------------------------------------------------------------------------

test("annulation : l'organisateur clôt la session, son message passe en « annulée » avec les boutons désactivés", async () => {
  const session = sessionFactice();
  const modifications = [];
  const interaction = interactionFactice({ customId: "SESSION_ANNULER", utilisateur: membre(ID_ORGANISATEUR, "orga") });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre, modification) => {
          modifications.push(modification);
          return { ...session, termine: true, annulee: true };
        },
      ],
    ],
    () => interactionsSession.annulerSession(interaction)
  );
  assert.deepStrictEqual(modifications, [{ $set: { termine: true, annulee: true } }]);
  assert.ok(interaction.maj[0].embeds[0].toJSON().title.includes("ession annulée"));
  assert.ok(interaction.maj[0].components[0].toJSON().components.every((bouton) => bouton.disabled === true));
});

test("annulation : un membre sans droit est refusé, un modérateur peut annuler", async () => {
  const session = sessionFactice();
  const autre = interactionFactice({ customId: "SESSION_ANNULER", utilisateur: membre(ID_AUTRE, "autre") });
  await avecFaux([[SessionPlanifiee, "findOne", async () => session]], () => interactionsSession.annulerSession(autre));
  assert.ok(autre.reponses[0].content.includes("Seul l'organisateur"), autre.reponses[0].content);
  assert.strictEqual(autre.maj.length, 0);

  const modo = interactionFactice({ customId: "SESSION_ANNULER", utilisateur: membre(ID_MODO, "modo"), staff: true });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => session],
      [SessionPlanifiee, "findOneAndUpdate", async () => ({ ...session, termine: true, annulee: true })],
    ],
    () => interactionsSession.annulerSession(modo)
  );
  assert.strictEqual(modo.maj.length, 1);
});

// ---------------------------------------------------------------------------
// Création
// ---------------------------------------------------------------------------

test("création : titre vide, date ou places invalides, session déjà à venir : rien n'est publié", async () => {
  const salon = salonFactice();
  const cas = [
    [{ titre: "  ", quand: "ce soir 21h" }, "titre ne peut pas être vide"],
    [{ titre: "Ranked", quand: "bientôt" }, "Je n'ai pas compris"],
    [{ titre: "Ranked", quand: "ce soir 21h", places: "1" }, "places doivent être"],
  ];
  for (const [champs, attendu] of cas) {
    const interaction = interactionFactice({ canal: salon, champs, utilisateur: membre(ID_ORGANISATEUR, "orga") });
    await avecFaux([[SessionPlanifiee, "findOne", async () => null]], () => interactionsSession.creerSession(interaction, MAINTENANT));
    assert.ok(interaction.reponses[0].content.includes(attendu), interaction.reponses[0].content);
  }

  const dejaPrevue = interactionFactice({
    canal: salon,
    champs: { titre: "Ranked", quand: "ce soir 21h" },
    utilisateur: membre(ID_ORGANISATEUR, "orga"),
  });
  await avecFaux([[SessionPlanifiee, "findOne", async () => sessionFactice()]], () =>
    interactionsSession.creerSession(dejaPrevue, MAINTENANT)
  );
  assert.ok(dejaPrevue.reponses[0].content.includes("déjà une session prévue"), dejaPrevue.reponses[0].content);
  assert.strictEqual(salon.envois.length, 0);
});

test("création : session publiée dans le salon, enregistrée avec ses places et sa date", async () => {
  const salon = salonFactice();
  const enregistrements = [];
  const interaction = interactionFactice({
    canal: salon,
    champs: { titre: "Ranked", quand: "demain 20h30", places: "4", precisions: "Vocal Discord" },
    utilisateur: membre(ID_ORGANISATEUR, "orga"),
  });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => null],
      [
        SessionPlanifiee,
        "create",
        async (document) => {
          enregistrements.push(document);
          return document;
        },
      ],
    ],
    () => interactionsSession.creerSession(interaction, MAINTENANT)
  );
  assert.strictEqual(salon.envois.length, 1);
  assert.strictEqual(enregistrements.length, 1);
  assert.deepStrictEqual(
    {
      places: enregistrements[0].places,
      debut: enregistrements[0].debut.toISOString(),
      organisateurId: enregistrements[0].organisateurId,
      messageId: enregistrements[0].messageId,
    },
    { places: 4, debut: "2026-12-12T19:30:00.000Z", organisateurId: ID_ORGANISATEUR, messageId: ID_MESSAGE }
  );
  assert.ok(interaction.reponses[0].content.includes("publiée"), interaction.reponses[0].content);
});

test("création : si l'enregistrement échoue, le message publié est retiré et l'erreur est signalée", async () => {
  const salon = salonFactice();
  const interaction = interactionFactice({
    canal: salon,
    champs: { titre: "Ranked", quand: "demain 20h30" },
    utilisateur: membre(ID_ORGANISATEUR, "orga"),
  });
  const journal = [];
  const original = console.error;
  console.error = (...args) => journal.push(args.map(String).join(" "));
  try {
    await avecFaux(
      [
        [SessionPlanifiee, "findOne", async () => null],
        [
          SessionPlanifiee,
          "create",
          async () => {
            throw new Error("base indisponible");
          },
        ],
      ],
      () => interactionsSession.creerSession(interaction, MAINTENANT)
    );
  } finally {
    console.error = original;
  }
  assert.strictEqual(salon.messagesPresents.get(ID_MESSAGE).supprime, true);
  assert.ok(interaction.suivis[0].content.includes("Une erreur est survenue"), JSON.stringify(interaction.suivis));
  assert.ok(journal.some((ligne) => ligne.includes("planification d'une session")));
});

// ---------------------------------------------------------------------------
// Rappel et clôture
// ---------------------------------------------------------------------------

test("rappel : envoyé une fois, 15 minutes avant, en notifiant seulement les personnes inscrites", async () => {
  const salon = salonFactice();
  const session = sessionFactice({ debut: new Date(MAINTENANT + 10 * MINUTE), viens: [ID_INSCRIT, ID_AUTRE], peutEtre: [ID_MODO] });
  const reclamations = [];
  const filtresReclamation = [];
  await avecFaux(
    [
      [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre, modification) => {
          reclamations.push(modification);
          filtresReclamation.push(filtre);
          return { ...session, rappelEnvoye: true };
        },
      ],
    ],
    () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
  );
  assert.deepStrictEqual(reclamations, [{ $set: { rappelEnvoye: true } }]);
  assert.deepStrictEqual(filtresReclamation, [{ _id: session._id, rappelEnvoye: false, termine: false, "viens.0": { $exists: true } }]);
  assert.strictEqual(salon.envois.length, 1);
  const { content, allowedMentions } = salon.envois[0];
  assert.ok(content.includes("appel"), content);
  assert.ok(content.includes(`<@${ID_INSCRIT}> <@${ID_AUTRE}>`), content);
  assert.ok(!content.includes(`<@${ID_MODO}>`), "les « peut-être » ne sont pas notifiés");
  assert.deepStrictEqual(allowedMentions, { users: [ID_INSCRIT, ID_AUTRE] });
});

test("rappel : sans inscrit, rien n'est réclamé ni envoyé : le rappel attend la première personne inscrite", async () => {
  const salon = salonFactice();
  const session = sessionFactice({ debut: new Date(MAINTENANT + 5 * MINUTE), viens: [] });
  const filtresReclamation = [];
  await avecFaux(
    [
      [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre) => {
          filtresReclamation.push(filtre);
          return null; // la base ne réclame que les sessions ayant au moins une personne inscrite
        },
      ],
    ],
    () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
  );
  assert.deepStrictEqual(filtresReclamation.map((filtre) => filtre["viens.0"]), [{ $exists: true }]);
  assert.strictEqual(salon.envois.length, 0);
});

test("rappel : plus de 50 inscrits, le rappel part en plusieurs messages sous les limites de Discord", async () => {
  const salon = salonFactice();
  const inscrits = Array.from({ length: 120 }, (_, indice) => `1000000000000${String(indice).padStart(5, "0")}`);
  const session = sessionFactice({ debut: new Date(MAINTENANT + 10 * MINUTE), viens: inscrits });
  await avecFaux(
    [
      [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
      [SessionPlanifiee, "findOneAndUpdate", async () => ({ ...session, rappelEnvoye: true })],
    ],
    () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
  );
  assert.strictEqual(salon.envois.length, 3);
  assert.ok(salon.envois.every((envoi) => envoi.content.length <= 2000), "un message dépasse 2000 caractères");
  assert.ok(salon.envois.every((envoi) => envoi.allowedMentions.users.length <= 100), "plus de 100 personnes notifiées");
  assert.deepStrictEqual(salon.envois.flatMap((envoi) => envoi.allowedMentions.users), inscrits);
});

test("rappel : un second passage qui perd la réclamation n'envoie rien et ne journalise rien", async () => {
  const salon = salonFactice();
  const session = sessionFactice({ debut: new Date(MAINTENANT + MINUTE), viens: [ID_INSCRIT] });
  const journal = [];
  const original = console.error;
  console.error = (...args) => journal.push(args.map(String).join(" "));
  try {
    await avecFaux(
      [
        [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
        [SessionPlanifiee, "findOneAndUpdate", async () => null],
      ],
      () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
    );
  } finally {
    console.error = original;
  }
  assert.strictEqual(salon.envois.length, 0);
  assert.strictEqual(journal.length, 0, "une réclamation perdue ne doit produire aucune erreur");
});

test("fenêtres : rappel pour les sessions entre 15 minutes avant et 15 minutes après leur début, clôture 3 heures après", async () => {
  const filtres = [];
  await avecFaux(
    [
      [
        SessionPlanifiee,
        "find",
        (filtre) => {
          filtres.push(filtre);
          return { limit: async () => [] };
        },
      ],
    ],
    () => utilsSession.rappelerSessions(botFactice(salonFactice()), MAINTENANT)
  );
  assert.strictEqual(filtres[0].debut.$lte.getTime(), MAINTENANT + 15 * MINUTE);
  assert.strictEqual(filtres[0].debut.$gte.getTime(), MAINTENANT - 15 * MINUTE);
  assert.strictEqual(filtres[1].debut.$lte.getTime(), MAINTENANT - 3 * HEURE);
  assert.strictEqual(filtres[1].termine, false);
});

test("clôture : une session commencée depuis plus de 3 heures est close et son message désactivé", async () => {
  const salon = salonFactice();
  const message = messageFactice(ID_MESSAGE);
  salon.messagesPresents.set(ID_MESSAGE, message);
  const session = sessionFactice({ debut: new Date(MAINTENANT - 4 * HEURE), viens: [ID_INSCRIT] });
  const modifications = [];
  await avecFaux(
    [
      [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [] : [session]) })],
      [
        SessionPlanifiee,
        "findOneAndUpdate",
        async (filtre, modification) => {
          modifications.push(modification);
          return { ...session, termine: true };
        },
      ],
    ],
    () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
  );
  assert.deepStrictEqual(modifications, [{ $set: { termine: true } }]);
  assert.strictEqual(message.editions.length, 1);
  assert.ok(message.editions[0].components[0].toJSON().components.every((bouton) => bouton.disabled === true));
  assert.strictEqual(salon.envois.length, 0);
});

test("une seule session ouverte par organisateur et par serveur : index unique partiel dans le modèle", () => {
  const index = SessionPlanifiee.schema.indexes().find(([champs]) => Object.keys(champs).join(",") === "guildId,organisateurId");
  assert.ok(index, "index { guildId, organisateurId } absent");
  assert.strictEqual(index[1].unique, true);
  assert.deepStrictEqual(index[1].partialFilterExpression, { termine: false });
});

test("création : si la base refuse une seconde session ouverte (demandes simultanées), le message est retiré sans erreur technique", async () => {
  const salon = salonFactice();
  const interaction = interactionFactice({
    canal: salon,
    champs: { titre: "Ranked", quand: "demain 20h30" },
    utilisateur: membre(ID_ORGANISATEUR, "orga"),
  });
  await avecFaux(
    [
      [SessionPlanifiee, "findOne", async () => null],
      [
        SessionPlanifiee,
        "create",
        async () => {
          throw Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
        },
      ],
    ],
    () => interactionsSession.creerSession(interaction, MAINTENANT)
  );
  assert.strictEqual(salon.messagesPresents.get(ID_MESSAGE).supprime, true, "le message publié doit être retiré");
  assert.strictEqual(interaction.suivis.length, 0, "ce n'est pas une erreur technique : aucun message d'erreur");
  assert.ok(interaction.reponses[0].content.includes("déjà une session prévue"), interaction.reponses[0].content);
});

test("rappel : un envoi en échec rend le rappel à la passe suivante, la tentative est comptée", async () => {
  const salon = salonFactice();
  salon.send = async () => {
    throw new Error("Discord indisponible");
  };
  const session = sessionFactice({ debut: new Date(MAINTENANT + 10 * MINUTE), viens: [ID_INSCRIT] });
  const misesAJour = [];
  const journal = [];
  const original = console.error;
  console.error = (...args) => journal.push(args.map(String).join(" "));
  try {
    await avecFaux(
      [
        [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
        [SessionPlanifiee, "findOneAndUpdate", async () => ({ ...session, rappelEnvoye: true })],
        [
          SessionPlanifiee,
          "updateOne",
          async (filtre, modification) => {
            misesAJour.push({ filtre, modification });
            return { modifiedCount: 1 };
          },
        ],
      ],
      () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
    );
  } finally {
    console.error = original;
  }
  assert.deepStrictEqual(misesAJour, [
    { filtre: { _id: session._id }, modification: { $set: { rappelEnvoye: false }, $inc: { tentativesRappel: 1 } } },
  ]);
  assert.ok(journal.some((ligne) => ligne.includes("Rappel impossible")), JSON.stringify(journal));
});

test("rappel : la première requête ne reprend qu'un rappel encore sous trois tentatives", async () => {
  const filtres = [];
  await avecFaux(
    [
      [
        SessionPlanifiee,
        "find",
        (filtre) => {
          filtres.push(filtre);
          return { limit: async () => [] };
        },
      ],
    ],
    () => utilsSession.rappelerSessions(botFactice(salonFactice()), MAINTENANT)
  );
  assert.deepStrictEqual(filtres[0].tentativesRappel, { $lt: 3 });
});

test("rappel : un envoi qui échoue après des lots déjà partis n'est pas repris, pour ne pas notifier deux fois", async () => {
  const salon = salonFactice();
  const inscrits = Array.from({ length: 120 }, (_, indice) => `1000000000000${String(indice).padStart(5, "0")}`);
  const session = sessionFactice({ debut: new Date(MAINTENANT + 10 * MINUTE), viens: inscrits });
  let appels = 0;
  salon.send = async (contenu) => {
    appels += 1;
    if (appels === 2) throw new Error("Discord indisponible");
    salon.envois.push(contenu);
    return messageFactice(ID_MESSAGE);
  };
  const misesAJour = [];
  const journal = [];
  const original = console.error;
  console.error = (...args) => journal.push(args.map(String).join(" "));
  try {
    await avecFaux(
      [
        [SessionPlanifiee, "find", (filtre) => ({ limit: async () => (filtre.rappelEnvoye === false ? [session] : []) })],
        [SessionPlanifiee, "findOneAndUpdate", async () => ({ ...session, rappelEnvoye: true })],
        [
          SessionPlanifiee,
          "updateOne",
          async (filtre, modification) => {
            misesAJour.push({ filtre, modification });
            return { modifiedCount: 1 };
          },
        ],
      ],
      () => utilsSession.rappelerSessions(botFactice(salon), MAINTENANT)
    );
  } finally {
    console.error = original;
  }
  assert.strictEqual(salon.envois.length, 1, "le premier lot est parti, le second a échoué");
  assert.strictEqual(misesAJour.length, 0, "un envoi partiel n'est pas repris");
  assert.ok(journal.some((ligne) => ligne.includes("partiel")), JSON.stringify(journal));
});

// ---------------------------------------------------------------------------
// Formulaire et commande
// ---------------------------------------------------------------------------

test("/session : la fenêtre s'ouvre avec son identifiant", async () => {
  const interaction = interactionFactice();
  await interactionsSession.ouvrirFormulaireSession(interaction);
  assert.strictEqual(interaction.reponses[0].modal.toJSON().custom_id, "SESSION_CREER_MODAL");
});

test("/session : ouverte à tous, sur les salons (pas en messages privés)", () => {
  assert.strictEqual(commandeSession.name, "session");
  assert.strictEqual(commandeSession.permission, "Aucune");
  assert.strictEqual(commandeSession.dm, false);
});

// ---------------------------------------------------------------------------
// Branchements
// ---------------------------------------------------------------------------

test("échéances : le passage de 30 secondes appelle aussi les rappels des sessions", () => {
  const source = fs.readFileSync(path.join(RACINE, "utils", "echeances.js"), "utf8");
  assert.ok(/await rappelerSessions\(bot, Date\.now\(\)\)/.test(source), "rappelerSessions n'est pas appelé dans le passage");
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
