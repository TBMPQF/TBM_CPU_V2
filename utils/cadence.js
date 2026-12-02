// Pause entre deux appels à l'API Discord : évite les rafales, qui déclenchent les limites de débit
// et, répétées, peuvent faire bannir l'IP du bot par Discord.
const DELAI_ENTRE_APPELS_MS = 1000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { pause, DELAI_ENTRE_APPELS_MS };
