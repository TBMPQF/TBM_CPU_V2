// Requêtes JSON avec le fetch natif de Node, à la place d'axios. Les appelants gardent le contrat qu'ils
// utilisaient avec axios :
// - une réponse hors 2xx lève une erreur avec `response.status` et `response.data` ;
// - une coupure réseau ou un délai dépassé lève une erreur avec `code` (EAI_AGAIN, ENOTFOUND, TimeoutError…),
//   que fetch range dans la cause de l'erreur ;
// - les paramètres valant undefined ou null sont omis de l'URL, comme le faisait axios.

const TIMEOUT_PAR_DEFAUT_MS = 10 * 1000;

function construireUrl(url, params) {
  const destination = new URL(url);
  for (const [cle, valeur] of Object.entries(params ?? {})) {
    if (valeur === undefined || valeur === null) continue;
    destination.searchParams.append(cle, String(valeur));
  }
  return destination.toString();
}

/**
 * @returns {Promise<any>} le corps de la réponse, lu comme JSON
 */
async function requeteJson(url, { methode = "GET", headers, params, corps, timeoutMs = TIMEOUT_PAR_DEFAUT_MS } = {}) {
  let reponse;
  try {
    // `corps` : texte déjà encodé (JSON, ou formulaire pour les POST). Absent pour les GET.
    reponse = await fetch(construireUrl(url, params), {
      method: methode,
      headers,
      body: corps,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (erreur) {
    const erreurReseau = new Error(erreur.message, { cause: erreur });
    erreurReseau.code = erreur.cause?.code ?? erreur.name;
    throw erreurReseau;
  }

  let donnees = null;
  try {
    donnees = await reponse.json();
  } catch {
    // Corps absent ou non JSON : la réponse reste utilisable si elle est réussie.
  }
  if (!reponse.ok) {
    throw Object.assign(new Error(`HTTP ${reponse.status}`), {
      response: { status: reponse.status, data: donnees },
    });
  }
  return donnees;
}

/**
 * Même contrat que requeteJson, pour une réponse texte (flux XML, par exemple).
 * @returns {Promise<string>} le corps de la réponse
 */
async function requeteTexte(url, { headers, params, timeoutMs = TIMEOUT_PAR_DEFAUT_MS } = {}) {
  let reponse;
  try {
    reponse = await fetch(construireUrl(url, params), {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (erreur) {
    const erreurReseau = new Error(erreur.message, { cause: erreur });
    erreurReseau.code = erreur.cause?.code ?? erreur.name;
    throw erreurReseau;
  }

  const corps = await reponse.text();
  if (!reponse.ok) {
    throw Object.assign(new Error(`HTTP ${reponse.status}`), {
      response: { status: reponse.status, data: corps },
    });
  }
  return corps;
}

module.exports = { requeteJson, requeteTexte, construireUrl, TIMEOUT_PAR_DEFAUT_MS };
