import { randomBytes } from "node:crypto";
import { readPublishedBarreDocument } from "@/server/services/brand-node/barre-document";
import { barreRelayBody, barreRelayTimeout, barreUpstreamUrl } from "@/server/services/brand-node/barre-connection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ token: string; path?: string[] }> };
const PRIVATE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };
const CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; script-src 'none'";
// The shell's only script. A film the browser cannot play (a ProRes .mov outside Safari) otherwise
// leaves a dead player without a word: a sentence follows it. A format the browser refuses
// (MEDIA_ERR_SRC_NOT_SUPPORTED, or every <source> failed) is not a cut reading (MEDIA_ERR_NETWORK
// or MEDIA_ERR_DECODE: the link's ten minutes, an unsteady connection): each has its sentence.
// A film that failed before the script ran is caught up: its error, or no source left
// (NETWORK_NO_SOURCE, where `error` stays null).
const UNREADABLE_FILM = "Ce film ne se lit pas dans ce navigateur. Demandez à l’agence une version en .mp4, ou réessayez depuis ce même lien.";
const INTERRUPTED_FILM = "La lecture du film a été interrompue. Réessayez depuis ce même lien.";
const SHELL_SCRIPT = "document.getElementById('imprimer-document').addEventListener('click',function(){window.print()});" +
  `var ILLISIBLE=${JSON.stringify(UNREADABLE_FILM)},INTERROMPU=${JSON.stringify(INTERRUPTED_FILM)};` +
  "function illisible(v,texte){if(v.getAttribute('data-illisible'))return;v.setAttribute('data-illisible','1');var p=document.createElement('p');p.className='pt-film-illisible';p.setAttribute('role','status');p.textContent=texte;v.insertAdjacentElement('afterend',p)}" +
  "function raison(v){var c=v.error&&v.error.code;return c===2||c===3?INTERROMPU:ILLISIBLE}" +
  "document.addEventListener('error',function(e){var t=e.target;if(t&&t.tagName==='SOURCE'){if(t.nextElementSibling&&t.nextElementSibling.tagName==='SOURCE')return;t=t.parentElement;if(t&&t.tagName==='VIDEO')illisible(t,ILLISIBLE)}else if(t&&t.tagName==='VIDEO')illisible(t,raison(t))},true);" +
  "Array.prototype.forEach.call(document.querySelectorAll('video'),function(v){if(v.error)illisible(v,raison(v));else if(v.networkState===3&&v.querySelector('source'))illisible(v,ILLISIBLE)});";
// La Barre's print style hides the film (planche.css, `.pg-film`): its sentence goes with it.
const SHELL_STYLE = "<style>@media print{.pt-film-illisible{display:none}}</style>";
const refused = () => new Response("Ce lien ne donne pas accès à un document publié. Il a pu être renouvelé ou révoqué.", { status: 404, headers: { ...PRIVATE, "Content-Security-Policy": CSP } });

async function serve(request: Request, context: Context) {
  const { token, path = [] } = await context.params;
  if (!/^[a-f0-9]{24}$/.test(token) || path.some((p) => !p || p.startsWith(".") || /[%\\/\u0000-\u001f\u007f]/.test(p))) return refused();
  try {
    // Current source grant on every request, including fonts, ranges and HEAD.
    const document = await readPublishedBarreDocument(token);
    if (!document) return refused();
    if (!path.length) return new Response(null, { status: 307, headers: { ...PRIVATE, Location: `/la-barre/partage/${token}/document` } });
    if (path.join("/") === "document") {
      const nonce = randomBytes(18).toString("base64");
      const styles = document.stylePaths.map((p) => `<link rel="stylesheet" href="${p.split("/").map(encodeURIComponent).join("/")}">`).join("");
      const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Douala" }).format(new Date(document.publishedAt));
      const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Document partagé — La Barre</title>${styles}${SHELL_STYLE}</head><body data-vue="partage" style="display:block"><div class="pt-page" style="padding-bottom:0"><div class="pt-tete"><p>Édition partagée le ${date}</p><div class="pt-tete-d"><button id="imprimer-document" type="button" class="b">Imprimer ce document</button></div></div></div><main>${document.html}</main><script nonce="${nonce}">${SHELL_SCRIPT}</script></body></html>`;
      return new Response(request.method === "HEAD" ? null : html, { headers: { ...PRIVATE, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CSP.replace("script-src 'none'", `script-src 'nonce-${nonce}'`) } });
    }
    const rel = path[0] === "media" ? path.slice(1).join("/") : path.join("/");
    const allowed = path[0] === "media" ? document.mediaPaths.includes(rel)
      : document.stylePaths.includes(rel) || /^styles\/polices\/[a-zA-Z0-9_-]+\.woff2?$/.test(rel);
    if (!allowed) return refused();
    // No session here and only reading, by ranges: a shorter delay than the team's (ADR-0216).
    // The signal bounds the wait for the headers; the body carries the same deadline (barreRelayBody).
    const delay = barreRelayTimeout(rel, "shared"), deadline = Date.now() + delay;
    const response = await fetch(barreUpstreamUrl(rel.split("/")), {
      method: request.method, cache: "no-store", redirect: "error",
      headers: request.headers.has("range") ? { range: request.headers.get("range")! } : {},
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(delay)]),
    });
    const headers = new Headers({ ...PRIVATE, "Content-Security-Policy": CSP });
    for (const key of ["content-type", "content-length", "content-range", "accept-ranges", "etag"])
      if (response.headers.has(key)) headers.set(key, response.headers.get(key)!);
    return new Response(request.method === "HEAD" ? null : barreRelayBody(response.body, deadline), { status: response.status, headers });
  } catch {
    return new Response("Le document n’a pas pu être relu. Réessayez depuis ce même lien.", { status: 503, headers: { ...PRIVATE, "Content-Security-Policy": CSP } });
  }
}

export const GET = serve;
export const HEAD = serve;
