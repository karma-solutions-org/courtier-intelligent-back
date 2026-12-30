// Faux service d'IA des émulateurs (IA_UPSTREAM_URL, .env.demo-courtier-intelligent) : il imite l'API Gemini.
// Un test dit d'avance ce que l'IA répond à chaque message du courtier :
//
//   PUT http://127.0.0.1:9988/reponses
//   { "assurance auto pour Hugo Petit": { "type": "chercher_client", "recherche": "Hugo Petit" },
//     "bonjour": { "status": 503 } }
//
// La clé est le texte exact du dernier message, ou le contenu du fichier pour un document à lire ; la valeur, le JSON rendu par l'IA, ou `{ status }` pour une panne.
// Un message sans réponse prévue reçoit une erreur 503, comme une IA en panne : l'extension, qui passe par le même
// service, se comporte alors comme sans IA. `PUT` remplace toutes les réponses.
import http from "node:http";
import { pathToFileURL } from "node:url";

export const FAKE_IA_PORT = 9988;

const _readBody = async request => {
  let body = "";
  for await (const chunk of request) body += chunk;
  return JSON.parse(body || "{}");
};

/** Démarre le faux service. `requests` : les corps reçus par `generateContent`, dans l'ordre. */
export function startFakeIa(port = FAKE_IA_PORT) {
  const requests = [];
  let replies = {};
  const server = http.createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const body = await _readBody(request).catch(() => null);
    if (body === null) return send(400, { error: "JSON invalide" });
    if (request.method === "PUT" && request.url === "/reponses") {
      replies = body;
      return send(200, {});
    }
    requests.push(body);
    const parts = body.contents?.at(-1)?.parts ?? [];
    const file = parts.find(part => part.inlineData)?.inlineData.data;
    const key = file ? Buffer.from(file, "base64").toString("utf8") : parts.at(-1)?.text;
    const reply = replies[key] ?? { status: 503 };
    if (reply.status) return send(reply.status, { error: { code: reply.status } });
    return send(200, {
      candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(reply) }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () =>
      resolve({
        requests,
        setReplies: next => (replies = next),
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakeIa();
  console.log(`Faux service d'IA : http://127.0.0.1:${FAKE_IA_PORT}`);
}
