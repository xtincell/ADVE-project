import { resolveClientIp } from "@/server/services/seshat/scan-rate-limit";
import { barreRelayBody, barreRelayTimeout, barreUpstreamUrl } from "./barre-connection";
import {
  BARRE_REVIEW_BODY_MAX, BARRE_REVIEW_FILES, BARRE_REVIEW_LIMITS, BARRE_REVIEW_SHELL, barreClientReviewEnabled, barreReviewMediaPaths,
  barreReviewResponseInput, currentBarreRevueGrant, readPublishedBarreRevue, relayBarreRevueResponse, takeBarreReviewBudget,
} from "./barre-revue";

/**
 * La page qu'un client ouvre depuis son lien de revue (ADR-0247), sous
 * `/la-barre/revue/<jeton>/` : sans compte, le jeton de l'adresse est son seul
 * droit, relu dans la base de La Barre à chaque requête. La coquille, cinq
 * fichiers de La Barre en liste exacte, la page publiée de la pièce, ses médias,
 * et sa réponse relayée au serveur natif.
 *
 * La route `/la-barre/[[...path]]` l'appelle avant toute session : une route
 * propre importerait un service depuis `app`, ce que la garde de couches refuse
 * (eslint-plugin-lafusee/boundaries-allowlist.js ne fait que décroître).
 */
type Asked = "page" | "data" | "file";

const TOKEN = /^[a-f0-9]{24}$/;
// Read by this page only: never embedded by another site, never kept, never indexed.
const PRIVATE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Resource-Policy": "same-origin" };
const CLOSED = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// A medium opened alone (a PDF, in its own tab): Chrome's PDF viewer still shows it under this policy (local recette, 4 December).
const MEDIA = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const NOTE = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The installation's Auth.js origin, never a forwarding header: the page's scripts, styles, media and requests stay under its own link. */
function shellPolicy(request: Request, token: string) {
  const base = `${publicOrigin(request)}/la-barre/revue/${token}/`;
  return ["default-src 'none'", `script-src ${base}app/epingle.js ${base}app/revue-client.js`, `style-src ${base}styles/revue-client.css`,
    `font-src ${base}styles/polices/`, `img-src ${base}media/`, `media-src ${base}media/`, `connect-src ${base}donnees.json ${base}reponse`,
    "object-src 'none'", "frame-src 'none'", "worker-src 'none'", "manifest-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join("; ");
}
const publicOrigin = (request: Request) => new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL || request.url).origin;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// The look of the page's own end screen (revue-client.css, `.rc-fin`), without its fonts: the link no longer opens them.
const NOTE_STYLE = "body{margin:0;padding:16px;background:#F3F1EC;color:#241C18;font:16px/1.5 system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif}" +
  "main{max-width:560px;margin:12vh auto 0;text-align:center}h1{margin:0 0 12px;font-size:clamp(24px,6vw,32px);line-height:1.2}p{margin:0;color:#6E665E}";
type Refusal = "unknown" | "unpublished" | "revoked" | "expired" | "unavailable" | "busy";
const day = (iso?: string) => iso ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "Africa/Douala" }).format(new Date(iso)) : null;
/** What a person reads when the link leads nowhere: why, and what to do. No script, no internal detail. */
function sentences(reason: Refusal, expiresAt?: string): [string, string] {
  if (reason === "revoked") return ["Ce lien n’est plus valable", "L’agence l’a retiré. Demandez-lui un nouveau lien."];
  if (reason === "expired") return ["Ce lien n’est plus valable", `Il a expiré${day(expiresAt) ? ` le ${day(expiresAt)}` : ""}. Demandez un nouveau lien à l’agence.`];
  if (reason === "unpublished") return ["Cette pièce ne s’ouvre pas encore", "L’agence ne l’a pas encore mise en ligne. Demandez-lui de vous renvoyer le lien."];
  if (reason === "unavailable") return ["La pièce ne s’ouvre pas pour le moment", "Réessayez dans un instant depuis ce même lien."];
  if (reason === "busy") return ["Trop de demandes d’un coup", "Attendez une minute, puis rouvrez ce lien."];
  return ["Ce lien ne mène à aucune pièce", "Vérifiez que l’adresse est complète, ou demandez un nouveau lien à l’agence."];
}
const CODES: Record<Refusal, string> = { unknown: "LIEN_INCONNU", unpublished: "PIECE_NON_PUBLIEE", revoked: "LIEN_REVOQUE", expired: "LIEN_EXPIRE", unavailable: "INDISPONIBLE", busy: "TROP_DE_DEMANDES" };
const STATUS: Record<Refusal, number> = { unknown: 404, unpublished: 404, revoked: 410, expired: 410, unavailable: 503, busy: 429 };

function refuse(asked: Asked, reason: Refusal, options: { expiresAt?: string; wait?: number; method?: string } = {}) {
  const [title, text] = sentences(reason, options.expiresAt);
  const headers: Record<string, string> = { ...PRIVATE, ...(options.wait ? { "Retry-After": String(options.wait) } : {}) };
  const status = STATUS[reason];
  if (asked === "data") return Response.json({ ok: false, code: CODES[reason], quoi: `${title}. ${text}` }, { status, headers: { ...headers, "Content-Security-Policy": CLOSED } });
  if (asked === "file") return new Response(options.method === "HEAD" ? null : `${title}. ${text}`, { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": CLOSED } });
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${escapeHtml(title)}</title><style>${NOTE_STYLE}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></body></html>`;
  return new Response(options.method === "HEAD" ? null : html, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": NOTE } });
}

/** A body read up to its limit, never further: null when it is larger. */
async function boundedText(request: Request, max: number) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    if (bytes > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const answerJson = (status: number, code: string, quoi: string, extra: Record<string, string> = {}) =>
  Response.json({ ok: false, code, quoi }, { status, headers: { ...PRIVATE, "Content-Security-Policy": CLOSED, ...extra } });

/** The client's answer: bounded, checked, its token taken from the address, relayed to La Barre's native server. */
async function answer(request: Request, token: string, ip: string) {
  const wait = takeBarreReviewBudget(`answer:${ip}`, BARRE_REVIEW_LIMITS.answerFromAddress);
  if (wait) return answerJson(429, "TROP_D_ENVOIS", "Trop d’envois d’un coup. Attendez une minute, puis réessayez.", { "Retry-After": String(wait) });
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return answerJson(403, "ORIGINE_REFUSEE", "Répondez depuis la page de la pièce.");
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return answerJson(415, "FORMAT_REFUSE", "Votre réponse n’a pas été acceptée. Rouvrez la page de la pièce, puis réessayez.");
  const tooLong = () => answerJson(413, "TROP_LOURD", "Votre réponse est trop longue. Raccourcissez vos remarques, puis réessayez.");
  if (Number(request.headers.get("content-length") || 0) > BARRE_REVIEW_BODY_MAX) return tooLong();
  const text = await boundedText(request, BARRE_REVIEW_BODY_MAX);
  if (text === null) return tooLong();
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = null; }
  const input = barreReviewResponseInput.safeParse(body);
  if (!input.success) return answerJson(400, "REPONSE_ILLISIBLE", "Votre réponse n’a pas été acceptée. Vérifiez votre nom et vos remarques, puis réessayez.");
  if (!barreClientReviewEnabled()) return answerJson(503, "ROUTE_FERMEE", "Votre réponse n’est pas partie : le service est momentanément indisponible. Réessayez dans un instant ; rien de ce que vous avez écrit n’est perdu.");
  try {
    // The native server checks the link again under its lock; this one spares it a doomed write.
    const grant = await currentBarreRevueGrant(token);
    if (grant.state === "unknown" || grant.state === "ambiguous") return answerJson(404, "LIEN_INCONNU", "Ce lien n’est plus valable. Demandez un nouveau lien à l’agence.");
    if (grant.state !== "active") return answerJson(410, grant.state === "revoked" ? "LIEN_REVOQUE" : "LIEN_EXPIRE", "Ce lien n’est plus valable. Demandez un nouveau lien à l’agence.");
    const linkWait = takeBarreReviewBudget(`link:${token}`, BARRE_REVIEW_LIMITS.answerThroughLink);
    if (linkWait) return answerJson(429, "TROP_D_ENVOIS", "Trop d’envois d’un coup. Attendez une minute, puis réessayez.", { "Retry-After": String(linkWait) });
    const relayed = await relayBarreRevueResponse(token, input.data);
    return Response.json(relayed.body, { status: relayed.status, headers: { ...PRIVATE, "Content-Security-Policy": CLOSED } });
  } catch {
    return answerJson(503, "RELAIS_INDISPONIBLE", "Votre réponse n’est pas partie : le service est momentanément indisponible. Réessayez dans un instant ; rien de ce que vous avez écrit n’est perdu.");
  }
}

export async function serveBarreRevuePage(request: Request, token: string, path: string[]) {
  const rel = path.join("/");
  const asked: Asked = !path.length || rel === "piece" ? "page" : rel === "donnees.json" || rel === "reponse" ? "data" : "file";
  const method = request.method;
  if (!TOKEN.test(token) || path.some((p) => !p || p.startsWith(".") || /[%\\/\u0000-\u001f\u007f]/.test(p))) return refuse(asked, "unknown", { method });
  const ip = resolveClientIp(request.headers);
  const wait = takeBarreReviewBudget(`request:${ip}`, BARRE_REVIEW_LIMITS.request);
  if (wait) return refuse(asked, "busy", { wait, method });
  if (rel === "reponse") {
    if (method !== "POST") return answerJson(405, "ECRITURE_SEULE", "Cette adresse reçoit une réponse depuis la page de la pièce.", { Allow: "POST" });
    return answer(request, token, ip);
  }
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { ...PRIVATE, Allow: "GET, HEAD" } });
  if (!barreClientReviewEnabled()) return refuse(asked, "unknown", { method });
  try {
    // The link and its page, read again on every request: shell, files, data and media alike.
    const page = await readPublishedBarreRevue(token);
    if (page.state !== "active") return refuse(asked, page.state, { expiresAt: page.expiresAt, method });
    if (!path.length) return new Response(null, { status: 307, headers: { ...PRIVATE, Location: `/la-barre/revue/${token}/piece` } });
    if (rel === "piece") {
      return new Response(method === "HEAD" ? null : BARRE_REVIEW_SHELL, { headers: { ...PRIVATE,
        "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": shellPolicy(request, token) } });
    }
    if (rel === "donnees.json") {
      const headers = { ...PRIVATE, "Content-Type": "application/json", "Content-Security-Policy": CLOSED };
      return method === "HEAD" ? new Response(null, { headers }) : Response.json(page.packet, { headers });
    }
    const media = path[0] === "media" ? path.slice(1).join("/") : null;
    if (media !== null ? !barreReviewMediaPaths(page.packet.media).includes(media) : !BARRE_REVIEW_FILES[rel]) return refuse(asked, "unknown", { method });
    const file = media ?? rel;
    // Only reading, by ranges, without a session: a shared link's delay (ADR-0216). The body carries the same deadline.
    const delay = barreRelayTimeout(file, "shared"), deadline = Date.now() + delay;
    const upstream = await fetch(barreUpstreamUrl(file.split("/")), {
      method, cache: "no-store", redirect: "error",
      headers: media !== null && request.headers.has("range") ? { range: request.headers.get("range")! } : {},
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(delay)]),
    });
    if (media === null && !upstream.ok) {
      await upstream.body?.cancel().catch(() => undefined);
      return refuse(asked, upstream.status === 404 ? "unknown" : "unavailable", { method });
    }
    const headers = new Headers({ ...PRIVATE, "Content-Security-Policy": media !== null ? MEDIA : CLOSED });
    for (const key of media !== null ? ["content-type", "content-length", "content-range", "accept-ranges", "etag"] : ["content-length", "etag"])
      if (upstream.headers.has(key)) headers.set(key, upstream.headers.get(key)!);
    // La Barre's files are served as what they are, whatever the native server says.
    if (media === null) headers.set("Content-Type", BARRE_REVIEW_FILES[rel]!);
    return new Response(method === "HEAD" ? null : barreRelayBody(upstream.body, deadline), { status: upstream.status, headers });
  } catch {
    return refuse(asked, "unavailable", { method });
  }
}
