const { MessageFlags } = require("discord.js");
const mongoose = require("mongoose");
const config = require("../config");
const interactionSetConfig = require("./interactionsetconfig");
const { signalerErreur } = require("../utils/erreursInteraction");
const { journaliserErreur } = require("../utils/erreurs");
const { gererBoutique } = require("../utils/boutique");
const { gererBoutiqueAdmin } = require("../utils/boutiqueAdmin");
const { reinitialiserMenu } = require("../utils/menuReset");
const {
  ouvrirChoixPrestige,
  afficherPrestige,
  ouvrirVueRoles,
  choisirNiveauRoles,
  enregistrerRoleNiveau,
  demanderReinitialisationRoles,
  reinitialiserRolesNiveaux,
  revenirEcranRoles,
} = require("../utils/menuRoles");
const {
  ouvrirChoixSalonSaviezVous,
  enregistrerSalonSaviezVous,
  envoyerSaviezVousMaintenant,
  reinitialiserSaviezVous,
} = require("../utils/saviezVous");
const {
  ouvrirChoixSalonMusique,
  enregistrerSalonMusique,
  envoyerEmbedMusiqueMaintenant,
  reinitialiserSalonMusique,
} = require("../utils/musique/setconfigMusique");
const { gererApexStats } = require("../interactions/apexStats");
const { gererSalonRoles } = require("../interactions/salonRoles");
const { gererActionSuggestion, reinitialiserSalonSuggestions } = require("../interactions/suggestions");
const { demanderSalonBienvenue, enregistrerSalonBienvenue, demanderSalonImplications, enregistrerSalonImplications, demanderSalonIdees, enregistrerSalonIdees, demanderSalonAnnonces, enregistrerSalonAnnonces, demanderRoleBienvenue, enregistrerRoleBienvenue, demanderRoleReglement, enregistrerRoleReglement } = require("../interactions/reglages");
const { ouvrirRaisonUnmute, unmuteAvecRaison, PREFIXE_UNMUTE } = require("../interactions/unmute");
const { choisirSanction, appliquerSanction, PREFIXE_TYPE_SANCTION, PREFIXE_RAISON_SANCTION } = require("../interactions/sanctions");
const { creerConcours, participerConcours, relancerTirage } = require("../interactions/concours");
const { creerSondage, voterSondage, PREFIXE_VOTE } = require("../interactions/sondage");
const { enregistrerAnniversaire, supprimerAnniversaire } = require("../interactions/anniversaire");
const { creerSession, repondreSession, annulerSession, PREFIXE_REPONSE, ID_ANNULER } = require("../interactions/session");
const {
  choisirSalonBingo, activerBingo, desactiverBingo, reinitialiserBingo, enregistrerSalonBingo,
  lancerBingoManuel, changerIndicesBingo, cyclerReglageBingo, changerRoleBingo, retirerRoleBingo,
} = require("../interactions/bingo");
const { CANCEL_PREFIX, handleCancelSearch, rechercherApex, rechercherCod, ouvrirVocalApex, ouvrirVocalCod } = require("../interactions/recherche");
const { ouvrirTicketDepuisMenu, ouvrirTicketAncienPanneau, demanderSuppressionTicket, supprimerSalonTicket, basculerVerrouTicket, prendreTicket, demanderSalonTickets, publierPanneauTicket, demanderRoleTickets, reinitialiserTickets, enregistrerSalonTickets, enregistrerRoleTickets } = require("../interactions/tickets");
const { demanderSalonTwitch, afficherListeStreamers, demanderAjoutStreamer, demanderRetraitStreamer, demanderRoleTwitch, reinitialiserTwitch, choisirDelaiInactivite, enregistrerSalonTwitch, recevoirPseudoStreamer, enregistrerStreamer, retirerStreamer, enregistrerRoleTwitch } = require("../interactions/twitch");
const { reclamerDailyXP, ouvrirRecuperationDaily, payerRecuperationCarriere, payerRecuperationFalconix, annulerRecuperationDaily, demanderSalonDaily, publierPanneauDaily, reinitialiserDaily, enregistrerSalonDaily, basculerFalconixDaily, ouvrirTauxDaily, enregistrerTauxDaily } = require("../interactions/daily");
const { basculerFalconixServeur, demanderMembreFalconix, choisirMembreFalconix, enregistrerMontantFalconix } = require("../interactions/falconix");
const { ouvrirChoixSalonLogs, reinitialiserSalonLogs, enregistrerSalonLogs, ouvrirChoixSalonReglement, enregistrerSalonReglement, reinitialiserSalonReglement, reinitialiserSalonAnnonces, reinitialiserSalonBienvenue, reinitialiserSalonImplications, enregistrerJournaux, activerTousLesJournaux, couperTousLesJournaux } = require("../interactions/setconfigEcrans");
const { publierPanneauReglement, validerReglement } = require("../interactions/reglement");

// Pas d'options de connexion : useNewUrlParser et useUnifiedTopology ne sont plus acceptés par le driver MongoDB 7 (Mongoose 9).
mongoose.connect(config.mongourl);

module.exports = {
  name: "interactionCreate",
  async execute(interaction, bot) {
    try {
      await traiterInteraction(interaction, bot);
    } catch (erreur) {
      await signalerErreur(interaction, erreur, { contexte: "interactionCreate" });
    }
  },
};

// Constructeurs de routes. Une route a une condition (si) et un gestionnaire (traiter), ou réclame l'interaction.
//   parId(id, traiter)            : identifiant exact, quel que soit le type d'interaction
//   parIdType(type, id, traiter)  : identifiant exact pour un type d'interaction (isButton, isStringSelectMenu...)
//   parPrefixe(type, prefixe, t)  : préfixe d'identifiant pour un type d'interaction
//   reclame(gestionnaire)         : gestionnaire qui réclame l'interaction quand il renvoie true (la chaîne s'arrête)
//   poursuivre(route)             : le gestionnaire n'arrête la chaîne que s'il renvoie true (ancien bloc sans return)
const parId = (id, traiter) => ({ si: (i) => i.customId === id, traiter });
const parIdType = (type, id, traiter) => ({ si: (i) => i[type]() && i.customId === id, traiter });
const parPrefixe = (type, prefixe, traiter) => ({ si: (i) => i[type]() && i.customId.startsWith(prefixe), traiter });
const reclame = (reclamer) => ({ reclamer });
const poursuivre = (route) => ({ ...route, suite: true });

// L'ordre compte : la première route qui correspond prend l'interaction.
const ROUTES = [
  // Boutique : bouton de /rank, achats des membres et réglages de /setconfig
  {
    si: (i) => i.customId?.startsWith("BOUTIQUE_"),
    traiter: (i, bot) => (i.customId.startsWith("BOUTIQUE_ADMIN_") ? gererBoutiqueAdmin(i) : gererBoutique(i, bot)),
  },
  // Salon des rôles (panneau public, choix des membres, réglages de /setconfig) et suggestions
  reclame(gererSalonRoles),
  reclame(gererActionSuggestion),
  // Niveaux et rôles des membres
  parPrefixe("isStringSelectMenu", "ROLE_MODIFY_SELECT_", (i) => choisirNiveauRoles(i)),
  parPrefixe("isRoleSelectMenu", "ROLE_PICK_", (i) => enregistrerRoleNiveau(i)),
  parPrefixe("isButton", "ROLE_BACK_", (i) => ouvrirVueRoles(i)),
  parPrefixe("isButton", "MODIFY_", (i) => ouvrirVueRoles(i)),
  // Bonus quotidien
  parId("DAILYXP", (i, bot) => reclamerDailyXP(i, bot)),
  parId("RECUPDAILY_BUTTON", (i) => ouvrirRecuperationDaily(i)),
  parId("CONFIRM_RECUPDAILY_CAREER", (i) => payerRecuperationCarriere(i)),
  parId("CONFIRM_RECUPDAILY_FALCONIX", (i) => payerRecuperationFalconix(i)),
  parId("CANCEL_RECUPDAILY_BUTTON", (i) => annulerRecuperationDaily(i)),
  // Menus et formulaires des panneaux et de /setconfig
  parIdType("isStringSelectMenu", "TICKET_SELECT", (i) => ouvrirTicketDepuisMenu(i)),
  parIdType("isChannelSelectMenu", "WELCOME_SALON_SELECT", (i) => enregistrerSalonBienvenue(i)),
  parIdType("isRoleSelectMenu", "WELCOME_ROLE_SELECT", (i) => enregistrerRoleBienvenue(i)),
  parIdType("isRoleSelectMenu", "REGL_ROLE_SELECT", (i) => enregistrerRoleReglement(i)),
  parIdType("isChannelSelectMenu", "IMPLICATION_SALON_SELECT", (i) => enregistrerSalonImplications(i)),
  parIdType("isChannelSelectMenu", "IDEE_SALON_SELECT", (i) => enregistrerSalonIdees(i)),
  parIdType("isChannelSelectMenu", "ANNONCE_SALON_SELECT", (i) => enregistrerSalonAnnonces(i)),
  parIdType("isChannelSelectMenu", "DAILY_SALON_SELECT", (i) => enregistrerSalonDaily(i)),
  parIdType("isChannelSelectMenu", "TICKET_SALON_SELECT", (i) => enregistrerSalonTickets(i)),
  parIdType("isRoleSelectMenu", "TICKET_ROLE_SELECT", (i) => enregistrerRoleTickets(i)),
  parIdType("isChannelSelectMenu", "TWITCH_SALON_SELECT", (i) => enregistrerSalonTwitch(i)),
  parIdType("isRoleSelectMenu", "TWITCH_ROLE_SELECT", (i) => enregistrerRoleTwitch(i)),
  parIdType("isModalSubmit", "TWITCH_AJOUT_MODAL", (i) => recevoirPseudoStreamer(i)),
  parPrefixe("isUserSelectMenu", "TWITCH_MEMBRE_SELECT_", (i) => enregistrerStreamer(i)),
  parIdType("isStringSelectMenu", "TWITCH_RETRAIT_SELECT", (i) => retirerStreamer(i)),
  parPrefixe("isChannelSelectMenu", "BINGO_SALON_SELECT_", (i) => enregistrerSalonBingo(i)),
  // Écran Bingo de /setconfig : indices cochés, rôle mentionné, réglages (boutons qui tournent)
  parIdType("isStringSelectMenu", "BINGO_INDICES", (i) => changerIndicesBingo(i)),
  parIdType("isRoleSelectMenu", "BINGO_ROLE_SELECT", (i) => changerRoleBingo(i)),
  parPrefixe("isButton", "BINGO_REGLAGE_", (i) => cyclerReglageBingo(i)),
  // Ancien panneau de rôles : il n'est plus géré, le membre en est prévenu. Le menu /setconfig continue ensuite.
  parIdType("isStringSelectMenu", "RoleCustomID", (i) => {
    reinitialiserMenu(i); // le menu du panneau revient à sa version de base
    return i.reply({ content: "Ce panneau de rôles n'est plus géré. Un administrateur doit republier le panneau des rôles.", flags: MessageFlags.Ephemeral }).catch(journaliserErreur("panneau de rôles obsolète : réponse au membre"));
  }),
  poursuivre({
    si: (i) => i.isStringSelectMenu() && i.customId === interactionSetConfig.name,
    traiter: (i) => {
      interactionSetConfig.execute(i).catch((erreur) => signalerErreur(i, erreur, { contexte: "/setconfig" }));
    },
  }),
  // Unmute, sanctions, concours, sondages, anniversaires et sessions
  parId("UNMUTE", (i) => ouvrirRaisonUnmute(i)),
  parPrefixe("isModalSubmit", PREFIXE_UNMUTE, (i) => unmuteAvecRaison(i)),
  parPrefixe("isStringSelectMenu", PREFIXE_TYPE_SANCTION, (i) => choisirSanction(i)),
  parPrefixe("isModalSubmit", PREFIXE_RAISON_SANCTION, (i) => appliquerSanction(i)),
  parIdType("isModalSubmit", "CONCOURS_CREER_MODAL", (i) => creerConcours(i)),
  parIdType("isButton", "CONCOURS_PARTICIPER", (i) => participerConcours(i)),
  parIdType("isButton", "CONCOURS_RELANCER", (i) => relancerTirage(i)),
  parIdType("isModalSubmit", "SONDAGE_CREER_MODAL", (i) => creerSondage(i)),
  parPrefixe("isButton", PREFIXE_VOTE, (i) => voterSondage(i)),
  parIdType("isModalSubmit", "ANNIVERSAIRE_MODAL", (i) => enregistrerAnniversaire(i)),
  parIdType("isButton", "ANNIVERSAIRE_SUPPRIMER", (i) => supprimerAnniversaire(i)),
  parIdType("isModalSubmit", "SESSION_CREER_MODAL", (i) => creerSession(i)),
  parPrefixe("isButton", PREFIXE_REPONSE, (i) => repondreSession(i)),
  parIdType("isButton", ID_ANNULER, (i) => annulerSession(i)),
  // Tickets (anciens panneaux et panneau courant)
  parId("CREATE_CHANNEL", (i) => ouvrirTicketAncienPanneau(i)),
  parId("DELETE_TICKET", (i) => demanderSuppressionTicket(i)),
  parId("VALID_DELETE", (i) => supprimerSalonTicket(i)),
  parId("TICKET_LOCK", (i) => basculerVerrouTicket(i)),
  parId("TICKET_CLAIM", (i) => prendreTicket(i)),
  // /setconfig : salons des logs et du règlement, réinitialisations
  poursuivre(parId("LOG_BUTTON", (i) => ouvrirChoixSalonLogs(i))),
  poursuivre(parId("LOG_DESAC", (i) => reinitialiserSalonLogs(i))),
  poursuivre(parId("LOG_SELECT_CHANNEL", (i) => enregistrerSalonLogs(i))),
  // Les trois menus des journaux (et l'ancien menu unique, LOG_JOURNAUX) : un seul gestionnaire, la chaîne s'arrête là.
  parPrefixe("isStringSelectMenu", "LOG_JOURNAUX", (i) => enregistrerJournaux(i)),
  parId("LOG_TOUT_ACTIVER", (i) => activerTousLesJournaux(i)),
  parId("LOG_TOUT_COUPER", (i) => couperTousLesJournaux(i)),
  // Saviez-vous
  parId("SAVIEZVOUS_BUTTON", (i) => ouvrirChoixSalonSaviezVous(i)),
  parId("SAVIEZVOUS_SELECT_CHANNEL", (i) => enregistrerSalonSaviezVous(i)),
  parId("SAVIEZVOUS_PUSH", (i) => envoyerSaviezVousMaintenant(i)),
  parId("SAVIEZVOUS_DESAC", (i) => reinitialiserSaviezVous(i)),
  // Musique
  parId("MUSIQUE_BUTTON", (i) => ouvrirChoixSalonMusique(i)),
  parId("MUSIQUE_SELECT_CHANNEL", (i) => enregistrerSalonMusique(i)),
  parId("MUSIQUE_PUSH", (i) => envoyerEmbedMusiqueMaintenant(i)),
  parId("MUSIQUE_DESAC", (i) => reinitialiserSalonMusique(i)),
  // Règlement
  poursuivre(parId("REGL_BUTTON", (i) => ouvrirChoixSalonReglement(i))),
  poursuivre(parId("REGL_SELECT_CHANNEL", (i) => enregistrerSalonReglement(i))),
  parId("REGL_PUSH", (i, bot) => publierPanneauReglement(i, bot)),
  poursuivre(parId("VALID_REGL", (i) => validerReglement(i))),
  poursuivre(parId("REGL_DESAC", (i) => reinitialiserSalonReglement(i))),
  // Rôles, panneaux publics et réglages de /setconfig
  parId("ROLE_LISTE", (i) => ouvrirChoixPrestige(i)),
  parId("ROLES_DESAC", (i) => demanderReinitialisationRoles(i)),
  parId("ROLES_DESAC_OUI", (i) => reinitialiserRolesNiveaux(i)),
  parId("ROLES_ANNULER", (i) => revenirEcranRoles(i)),
  parIdType("isStringSelectMenu", "SELECT_PRESTIGE_ROLE", (i) => afficherPrestige(i)),
  parId("WELCOME_BUTTON", (i) => demanderSalonBienvenue(i)),
  parId("REGL_ROLE", (i) => demanderRoleReglement(i)),
  parId("WELCOME_ROLE", (i) => demanderRoleBienvenue(i)),
  parId("IMPLICATION_BUTTON", (i) => demanderSalonImplications(i)),
  parId("DAILY_BUTTON", (i) => demanderSalonDaily(i)),
  parId("DAILY_PUSH", (i, bot) => publierPanneauDaily(i, bot)),
  parId("IDEE_BUTTON", (i) => demanderSalonIdees(i)),
  parId("TICKET_BUTTON", (i) => demanderSalonTickets(i)),
  parId("TICKET_PUSH", (i, bot) => publierPanneauTicket(i, bot)),
  parId("TICKET_ROLE", (i) => demanderRoleTickets(i)),
  parId("BINGO_BUTTON", (i) => choisirSalonBingo(i)),
  parId("BINGO_PUSH", (i) => activerBingo(i)),
  parId("BINGO_DISABLE", (i) => desactiverBingo(i)),
  parId("TWITCH_BUTTON", (i) => demanderSalonTwitch(i)),
  parId("TWITCH_LISTE", (i) => afficherListeStreamers(i)),
  parId("TWITCH_ADD_STREAMER", (i) => demanderAjoutStreamer(i)),
  parId("TWITCH_REMOVE_STREAMER", (i) => demanderRetraitStreamer(i)),
  parId("TWITCH_ROLE", (i) => demanderRoleTwitch(i)),
  parId("ANNONCE_BUTTON", (i) => demanderSalonAnnonces(i)),
  poursuivre(parId("ANNONCE_DESAC", (i) => reinitialiserSalonAnnonces(i))),
  parId("TWITCH_DESAC", (i) => reinitialiserTwitch(i)),
  // Délai sans live (Twitch, /setconfig) : le choix enregistré redessine l'écran Twitch
  parIdType("isStringSelectMenu", "TWITCH_DELAI", (i) => choisirDelaiInactivite(i)),
  poursuivre(parId("WELCOME_DESAC", (i) => reinitialiserSalonBienvenue(i))),
  poursuivre(parId("IMPLICATION_DESAC", (i) => reinitialiserSalonImplications(i))),
  parId("SUGG_DESAC", (i) => reinitialiserSalonSuggestions(i)),
  parId("DAILY_DESAC", (i) => reinitialiserDaily(i)),
  parId("DAILY_FALCONIX_TOGGLE", (i) => basculerFalconixDaily(i)),
  parId("DAILY_FALCONIX_TAUX", (i) => ouvrirTauxDaily(i)),
  parIdType("isModalSubmit", "DAILY_FALCONIX_TAUX_MODAL", (i) => enregistrerTauxDaily(i)),
  // Falconix du serveur (/setconfig, section Falconix) : interrupteur, puis ajout ou retrait pour un membre
  parId("FALCONIX_TOGGLE", (i) => basculerFalconixServeur(i)),
  parId("FALCONIX_AJOUTER", (i) => demanderMembreFalconix(i, "ajouter")),
  parId("FALCONIX_RETIRER", (i) => demanderMembreFalconix(i, "retirer")),
  parPrefixe("isUserSelectMenu", "FALCONIX_MEMBRE|", (i) => choisirMembreFalconix(i)),
  parPrefixe("isModalSubmit", "FALCONIX_MONTANT|", (i) => enregistrerMontantFalconix(i)),
  parId("TICKET_DESAC", (i) => reinitialiserTickets(i)),
  parId("BINGO_DESAC", (i) => reinitialiserBingo(i)),
  parId("BINGO_LANCER", (i) => lancerBingoManuel(i)),
  parId("BINGO_ROLE_RETIRER", (i) => retirerRoleBingo(i)),
  // Recherche de partenaires et vocaux (Apex Legends, Call of Duty)
  parId("SEARCHMATE_APEX_BUTTON", (i) => rechercherApex(i)),
  parId("SEARCHMATE_COD_BUTTON", (i) => rechercherCod(i)),
  poursuivre(parPrefixe("isButton", CANCEL_PREFIX, async (i) => {
    await handleCancelSearch(i);
  })),
  parId("OPENVOC_APEX_BUTTON", (i) => ouvrirVocalApex(i)),
  parId("OPENVOC_COD_BUTTON", (i) => ouvrirVocalCod(i)),
  // Statistiques Apex Legends (bouton et modale d'enregistrement) : voir interactions/apexStats.js
  reclame(gererApexStats),
  // Bouton statistique Call of Duty (pas encore disponible)
  poursuivre(parId("STATS_COD_BUTTON", async (i) => {
    await i.reply({ content: "Ceci n'est malheuresement pas encore disponible.", flags: MessageFlags.Ephemeral });
  })),
];

// Traitement d'une interaction. Une erreur non gérée ici est signalée à la personne qui a cliqué, et journalisée.
async function traiterInteraction(interaction, bot) {
  for (const route of ROUTES) {
    if (route.reclamer) {
      if (await route.reclamer(interaction)) return;
      continue;
    }
    if (!route.si(interaction)) continue;
    const arret = await route.traiter(interaction, bot);
    if (!route.suite || arret === true) return;
  }
  await executerCommande(interaction, bot);
}

// Commandes slash : seulement si aucune route n'a pris l'interaction.
async function executerCommande(interaction, bot) {
  if (interaction.channel === null) return;
  if (!interaction.isCommand()) return;
  if (!bot.commands.has(interaction.commandName)) return;

  const TIMEOUT_MS = 5000;
  const timeout = setTimeout(async () => {
    if (interaction.deferred || interaction.replied) return;

    try {
      await interaction.reply({
        content: "**L'exécution de la commande prend plus de temps que prévu. Merci de patienter...**",
        flags: MessageFlags.Ephemeral,
      });
    } catch (_) {}
  }, TIMEOUT_MS);

  try {
    await bot.commands.get(interaction.commandName).execute(interaction, bot);
  } catch (error) {
    await signalerErreur(interaction, error, {
      contexte: `Commande /${interaction.commandName}`,
      message: "**Une erreur est survenue lors de l'exécution de la commande -> contacte `tbmpqf`.**",
    });
  } finally {
    clearTimeout(timeout);
  }
}
