const mongoose = require('mongoose');

const serverConfigSchema = new mongoose.Schema({
  serverID: { type: String, required: true },
  serverName: { type: String, required: true },
  roleChannelID :{ type: String, default: null },
  roleChannelName: { type: String, default: null },
  logChannelID: { type: String, default: null },
  logChannelName: { type: String, default: null },
  reglementChannelID: { type: String, default: null },
  reglementChannelName: { type: String, default: null },
  dailyChannelID: { type: String, default: null },
  dailyChannelName: { type: String, default: null },
  welcomeChannelID: { type: String, default: null },
  welcomeChannelName: { type: String, default: null },
  roleWelcomeID: { type: String, default: null },
  roleWelcomeName: { type: String, default: null },
  implicationsChannelID: { type: String, default: null },
  implicationsChannelName: { type: String, default: null },
  lastBumpMessageID: { type: String,  default: null },
  suggestionsChannelID: { type: String, default: null },
  suggestionsChannelName: { type: String, default: null },
  ticketChannelID: { type: String, default: null },
  ticketChannelName: { type: String, default: null },
  ticketPanelMessageID: { type: String, default: null },
  ticketAdminRoleID : { type: String, default: null },
  ticketAdminRoleName : { type: String, default: null },
  roleReglementID : { type: String, default: null },
  roleReglementName : { type: String, default: null },
  bingoChannelID : { type: String, default: null },
  bingoChannelName : { type: String, default: null },
  TwitchChannelID : { type: String, default: null },
  TwitchChannelName : { type: String, default: null },
  TwitchRoleName : { type: String, default: null },
  TwitchRoleID : { type: String, default: null },
  TwitchDelaiInactiviteJours : { type: Number, default: null }, // jours sans live avant suppression du message de live ; 0 = jamais ; null = 7 jours
  AnnoucementChannelID : { type: String, default: null },
  AnnoucementChannelName : { type: String, default: null },
  dernierRecap: { type: String, default: null }, // date (AAAA-MM-JJ) du dimanche du dernier récapitulatif publié
  saviezVousChannelID: { type: String, default: null },
  saviezVousChannelName: { type: String, default: null },
  saviezVousDernierEnvoi: { type: Date, default: null },
  saviezVousMessageID: { type: String, default: null },
  saviezVousMessageChannelID: { type: String, default: null },
  musiqueChannelID: { type: String, default: null }, // salon des demandes de musique (/setconfig, section Musique) ; null : musique coupée sur ce serveur
  musiqueChannelName: { type: String, default: null },
  dailyMessageID: { type: String, default: null },
  dailyDernierEnvoi: { type: Date, default: null },
  journauxDesactives: { type: [String], default: [] }, // clés des journaux coupés dans /setconfig ; absent de la liste = journal actif
  connexionMessageID: { type: String, default: null }, // message « Je viens tout juste de me connecter », remplacé à chaque démarrage
  connexionCommit: { type: String, default: null }, // commit annoncé au dernier démarrage (« NEW » dans le footer s'il change)
  dailyFalconixActif: { type: Boolean, default: true }, // le Daily peut offrir un bonus en Falconix (réglé dans /setconfig)
  dailyFalconixTaux: { type: Number, default: 8 }, // chance en % du bonus Falconix à chaque Daily (de 0 à 100)
  falconixActif: { type: Boolean, default: true }, // Falconix du serveur (/setconfig, section Falconix) ; coupés : ni boutique, ni gains
}, { versionKey: false, strict: true });

module.exports = mongoose.model('ServerConfig', serverConfigSchema, 'Serveur Channels');
