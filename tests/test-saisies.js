"use strict";
// Tests des saisies par menus (utils/saisies.js) et de leur usage : les réglages daily, tickets, Twitch et bingo
// n'attendent plus de réponse tapée dans le salon. Lancement : node tests/test-saisies.js (depuis la racine du dépôt).
// Aucun réseau ni base : on teste les constructeurs de menus, les validations et le code source des modules.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { ChannelType } = require("discord.js");
const { MAX_OPTIONS_MENU, menuSalon, menuRole, menuMembre, menuChoix, pseudoTwitchValide, erreurRoleAttribuable } = require(path.join(__dirname, "..", "utils", "saisies.js"));

const tests = [];
function test(nom, fonction) {
  tests.push({ nom, fonction });
}

// Types de composants Discord : 3 = menu déroulant, 5 = membre, 6 = rôle, 8 = salon.
const TYPE_MENU_TEXTE = 3;
const TYPE_MENU_MEMBRE = 5;
const TYPE_MENU_ROLE = 6;
const TYPE_MENU_SALON = 8;

function composant(ligne) {
  return ligne.toJSON().components[0];
}

test("menu salon : salon texte uniquement, un seul choix obligatoire", () => {
  const menu = composant(menuSalon("DAILY_SALON_SELECT", "Salon du Daily"));
  assert.strictEqual(menu.type, TYPE_MENU_SALON);
  assert.strictEqual(menu.custom_id, "DAILY_SALON_SELECT");
  assert.deepStrictEqual(menu.channel_types, [ChannelType.GuildText]);
  assert.strictEqual(menu.min_values, 1);
  assert.strictEqual(menu.max_values, 1);
});

test("menu salon : les types de salon peuvent être précisés", () => {
  const menu = composant(menuSalon("X", "Salon", [ChannelType.GuildText, ChannelType.GuildAnnouncement]));
  assert.deepStrictEqual(menu.channel_types, [ChannelType.GuildText, ChannelType.GuildAnnouncement]);
});

test("menu rôle et menu membre : bons types, un seul choix", () => {
  const role = composant(menuRole("TICKET_ROLE_SELECT", "Rôle"));
  assert.strictEqual(role.type, TYPE_MENU_ROLE);
  assert.strictEqual(role.custom_id, "TICKET_ROLE_SELECT");
  assert.strictEqual(role.max_values, 1);
  const membre = composant(menuMembre("TWITCH_MEMBRE_SELECT_Ninja_42", "Membre"));
  assert.strictEqual(membre.type, TYPE_MENU_MEMBRE);
  assert.strictEqual(membre.custom_id, "TWITCH_MEMBRE_SELECT_Ninja_42");
});

test("menu de choix : au plus 25 options, sans valeur en double", () => {
  const choix = [];
  for (let i = 0; i < 30; i++) choix.push({ label: `Streamer ${i}`, value: `s${i % 27}` });
  const menu = composant(menuChoix("TWITCH_RETRAIT_SELECT", "Streamer", choix));
  assert.strictEqual(menu.type, TYPE_MENU_TEXTE);
  assert.ok(menu.options.length <= MAX_OPTIONS_MENU);
  const valeurs = menu.options.map((option) => option.value);
  assert.strictEqual(new Set(valeurs).size, valeurs.length, "valeurs en double");
});

test("menu de choix : la description est facultative", () => {
  const menu = composant(menuChoix("X", "Choix", [{ label: "Un", value: "1" }, { label: "Deux", value: "2", description: "Discord : 42" }]));
  assert.strictEqual(menu.options[0].description, undefined);
  assert.strictEqual(menu.options[1].description, "Discord : 42");
  assert.strictEqual(menu.options[1].label, "Deux");
  assert.strictEqual(menu.options[1].value, "2");
});

test("pseudo Twitch : nettoyé quand il est valide", () => {
  assert.strictEqual(pseudoTwitchValide("  Ninja_42 "), "Ninja_42");
  assert.strictEqual(pseudoTwitchValide("a"), "a");
  assert.strictEqual(pseudoTwitchValide("a".repeat(25)), "a".repeat(25));
});

test("pseudo Twitch : refusé s'il est vide, trop long, ou avec espaces et accents", () => {
  for (const mauvais of ["", "   ", "a".repeat(26), "ninja 42", "été", "ninja-42", undefined, null]) {
    assert.strictEqual(pseudoTwitchValide(mauvais), null, `accepté à tort : ${JSON.stringify(mauvais)}`);
  }
});

test("rôle : absent, @everyone et rôle trop haut sont refusés ; un rôle sous le bot passe", () => {
  const options = { guildId: "serveur", positionBot: 10 };
  assert.match(erreurRoleAttribuable(null, options), /invalide/);
  assert.match(erreurRoleAttribuable({ id: "serveur", position: 0 }, options), /everyone/);
  assert.match(erreurRoleAttribuable({ id: "r1", position: 10 }, options), /inférieur/);
  assert.match(erreurRoleAttribuable({ id: "r2", position: 11 }, options), /inférieur/);
  assert.strictEqual(erreurRoleAttribuable({ id: "r3", position: 9 }, options), null);
});

// Les réglages qui passaient par un message tapé dans le salon ne doivent plus avoir de collecteur.
for (const module of ["interactions/daily.js", "interactions/tickets.js", "interactions/twitch.js", "interactions/bingo.js", "interactions/reglages.js", "interactions/unmute.js", "interactions/sanctions.js", "interactions/concours.js", "interactions/sondage.js", "interactions/anniversaire.js", "Events/interactionCreate.js"]) {
  test(`${module} : aucun collecteur de messages (réponse tapée dans le salon)`, () => {
    const source = fs.readFileSync(path.join(__dirname, "..", module), "utf8");
    assert.strictEqual(source.includes("createMessageCollector"), false);
  });
}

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
