"use strict";
// Tests des requêtes JSON (utils/http.js), écrites avec fetch natif au lieu d'axios : statut hors 2xx, codes
// réseau, délai, paramètres omis et corps non JSON. Lancement : node tests/test-http.js (depuis la racine du dépôt).
// Aucun réseau : fetch est remplacé par une fonction qui enregistre la requête et répond selon le scénario.
const assert = require("assert");
const path = require("path");

const RACINE = path.join(__dirname, "..");
const { requeteJson, construireUrl } = require(path.join(RACINE, "utils", "http.js"));

// Requêtes reçues par le faux fetch, et réponse à donner (un objet réponse, ou une erreur à lancer).
let requetes = [];
let scenario = null;
globalThis.fetch = async (url, options) => {
  requetes.push({ url, options });
  if (scenario instanceof Error) throw scenario;
  return scenario;
};

function reponse({ statut = 200, corps = null, corpsBrut = null } = {}) {
  return {
    ok: statut >= 200 && statut < 300,
    status: statut,
    json: async () => {
      if (corpsBrut !== null) return JSON.parse(corpsBrut);
      return corps;
    },
  };
}

// Erreur réseau telle que fetch la produit : le code est dans la cause.
function erreurReseau(code) {
  const cause = new Error(`getaddrinfo ${code}`);
  cause.code = code;
  return Object.assign(new TypeError("fetch failed"), { cause });
}

let echecs = 0;
async function test(nom, fonction) {
  requetes = [];
  scenario = null;
  try {
    await fonction();
    process.stdout.write(`  ✔ ${nom}\n`);
  } catch (erreur) {
    echecs++;
    process.stdout.write(`  ✘ ${nom}\n    ${erreur.message}\n`);
  }
}

(async () => {
  await test("réponse réussie : corps JSON renvoyé", async () => {
    scenario = reponse({ corps: { data: [{ id: 1 }] } });
    assert.deepStrictEqual(await requeteJson("https://api.test/x"), { data: [{ id: 1 }] });
  });

  await test("statut hors 2xx : erreur avec response.status et response.data", async () => {
    scenario = reponse({ statut: 403, corps: { message: "accès refusé" } });
    await assert.rejects(requeteJson("https://api.test/x"), (erreur) => {
      assert.strictEqual(erreur.response.status, 403);
      assert.deepStrictEqual(erreur.response.data, { message: "accès refusé" });
      assert.strictEqual(erreur.message, "HTTP 403");
      return true;
    });
  });

  await test("statut 429 et 503 : même forme d'erreur, avec le statut", async () => {
    for (const statut of [429, 503]) {
      scenario = reponse({ statut, corps: null });
      await assert.rejects(requeteJson("https://api.test/x"), (erreur) => erreur.response.status === statut);
    }
  });

  await test("erreur réseau : le code EAI_AGAIN ou ENOTFOUND est lu dans la cause", async () => {
    for (const code of ["EAI_AGAIN", "ENOTFOUND"]) {
      scenario = erreurReseau(code);
      await assert.rejects(requeteJson("https://api.test/x"), (erreur) => erreur.code === code && erreur.response === undefined);
    }
  });

  await test("délai dépassé : code TimeoutError", async () => {
    const delai = new Error("The operation was aborted due to timeout");
    delai.name = "TimeoutError";
    scenario = delai;
    await assert.rejects(requeteJson("https://api.test/x"), (erreur) => erreur.code === "TimeoutError");
  });

  await test("paramètres : undefined et null omis, valeurs numériques écrites", () => {
    const url = construireUrl("https://api.test/matches", { dateFrom: undefined, dateTo: null, limit: 100, team: "524" });
    assert.strictEqual(url, "https://api.test/matches?limit=100&team=524");
  });

  await test("requête : méthode, en-têtes, délai d'attente et paramètres transmis à fetch", async () => {
    scenario = reponse({ corps: {} });
    await requeteJson("https://api.test/token", { methode: "POST", headers: { "Client-ID": "abc" }, params: { grant: "x" }, timeoutMs: 1234 });
    const envoi = requetes[0];
    assert.strictEqual(envoi.url, "https://api.test/token?grant=x");
    assert.strictEqual(envoi.options.method, "POST");
    assert.deepStrictEqual(envoi.options.headers, { "Client-ID": "abc" });
    assert.ok(envoi.options.signal instanceof AbortSignal, "un délai d'attente est fixé");
  });

  await test("corps non JSON sur une réponse réussie : null, sans erreur", async () => {
    scenario = reponse({ corpsBrut: "pas du JSON" });
    scenario.json = async () => { throw new SyntaxError("Unexpected token p"); };
    assert.strictEqual(await requeteJson("https://api.test/x"), null);
  });

  await test("corps non JSON sur une erreur HTTP : l'erreur porte le statut, data reste null", async () => {
    scenario = reponse({ statut: 502 });
    scenario.json = async () => { throw new SyntaxError("Unexpected token <"); };
    await assert.rejects(requeteJson("https://api.test/x"), (erreur) => erreur.response.status === 502 && erreur.response.data === null);
  });

  if (echecs) {
    process.stderr.write(`\n${echecs} test(s) en échec\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("\nTous les tests des requêtes JSON passent\n");
  }
})();
