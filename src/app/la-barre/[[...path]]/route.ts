import { auth } from "@/lib/auth/config";
import { getOperatorContext } from "@/server/services/operator-isolation";
import { barreRelayBody, barreRelayTimeout, barreUpstreamUrl, canAccessBarre } from "@/server/services/brand-node/barre-connection";
import { getBarreBrandContext } from "@/server/services/brand-node/barre-context";
import { barrePublicationInput, publishBarreDocument } from "@/server/services/brand-node/barre-document";
import { barreReviewInput, receiveBarreCampaignReview } from "@/server/services/brand-node/barre-review";
import { barreClientReviewEnabled, barreRevueInput, publishBarreRevue } from "@/server/services/brand-node/barre-revue";
import { serveBarreRevuePage } from "@/server/services/brand-node/barre-revue-page";
import { barreActorDeclaration, saveBarreBase } from "@/server/services/brand-node/barre-attestation";
import { isBarreEnginePath, relayBarreEngine } from "@/server/services/brand-node/barre-moteur";
import { ACCESS_PAGE_HEADERS, barreAccessPage, barreRequestKind } from "../access-page";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path?: string[] }> };
const PRIVATE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
const READ_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];
// x-la-barre-taille: the size the workstation announces, which La Barre checks against what it received.
const REQUEST_HEADERS = ["content-type", "range", "if-match", "if-none-match", "if-modified-since", "x-base", "x-la-barre-taille"];
const message = (text: string, status: number) => new Response(text, { status, headers: PRIVATE });
const page = (html: string, status: number) => new Response(html, { status, headers: { ...PRIVATE, ...ACCESS_PAGE_HEADERS } });

async function serve(request: Request, context: Context) {
  // Next's internal Request URL can use localhost behind a TLS-terminating proxy.
  // Reuse the installation's Auth.js origin, never a caller-supplied forwarding header.
  const publicOrigin = new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL || request.url).origin;
  const { path = [] } = await context.params;
  // The client's review page (ADR-0247): no account and no session, the token in its address is its only grant.
  if (path[0] === "revue" && path.length > 1) return serveBarreRevuePage(request, path[1]!, path.slice(2));
  // A person reading a refusal gets a way in; a data request keeps its plain refusal.
  // The bare mount returns to the application itself, whose hash route the login keeps.
  const kind = barreRequestKind(request);
  const current = new URL(request.url);
  const login = new URL("/login", publicOrigin);
  login.searchParams.set("callbackUrl", path.length ? current.pathname + current.search : "/la-barre/index.html");
  const session = await auth();
  if (!session?.user?.id) {
    // Data requests must not receive a login page as JSON. curl and the delivery
    // receipts (any type, or no Accept at all) keep this plain 401.
    if (kind === "navigation") return new Response(null, { status: 307, headers: { ...PRIVATE, Location: login.href } });
    if (kind === "page") return page(barreAccessPage("sign-in", { login: login.href }), 401);
    return message("Connectez-vous pour ouvrir La Barre.", 401);
  }
  // Re-read the current assignment; a JWT, link or supplied operator ID is never a grant.
  const actor = await getOperatorContext(session.user.id);
  if (!canAccessBarre(actor)) {
    if (kind === "data") return message("La Barre n’est pas reliée à votre équipe.", 403);
    return page(barreAccessPage("team", { login: login.href, account: session.user.email }), 403);
  }

  if (!path.length) return new Response(null, { status: 307, headers: { ...PRIVATE, Location: "/la-barre/index.html" } });
  const rel = path.join("/");
  const readOnly = request.method === "GET" || request.method === "HEAD";
  // La Barre's engine (reading a document, drafting a platform, signing the engine in): its own guards.
  if (isBarreEnginePath(path)) return relayBarreEngine(request, path, actor, publicOrigin);
  if (rel === "contexte.json" && readOnly) {
    const ids = new URL(request.url).searchParams.getAll("brand");
    if (ids.length > 200 || ids.some((id) => !/^[a-zA-Z0-9_-]{1,200}$/.test(id))) return message("Les références demandées ne sont pas reconnues.", 400);
    try {
      // The authenticated person is declared once the installation can seal their gestures (ADR-0245).
      const [brandContext, person] = await Promise.all([
        getBarreBrandContext(actor, ids.length ? [...new Set(ids)] : undefined), barreActorDeclaration(actor.userId)]);
      return Response.json({ ...brandContext, ...person }, { headers: PRIVATE });
    }
    catch { return message("Les références de marque n’ont pas pu être relues.", 503); }
  }
  if (rel === "publication") {
    if (request.method !== "POST") return message("Ouvrez le document depuis son dossier pour le partager.", 405);
    if (!["ADMIN", "OPERATOR"].includes(actor.role)) return message("Le partage est pris en charge par votre équipe.", 403);
    if (request.headers.get("origin") !== publicOrigin) return message("Ouvrez La Barre pour publier ce document.", 403);
    try {
      if (Number(request.headers.get("content-length") || 0) > 2_048) return message("Demande trop volumineuse.", 413);
      const text = await request.text();
      if (text.length > 2_048) return message("Demande trop volumineuse.", 413);
      const input = barrePublicationInput.safeParse(JSON.parse(text));
      if (!input.success) return Response.json({ quoi: "Le document à partager n’est pas reconnu." }, { status: 400, headers: PRIVATE });
      return Response.json(await publishBarreDocument(input.data, actor), { headers: PRIVATE });
    } catch {
      return Response.json({ quoi: "La publication n’a pas été reçue. Votre travail reste dans son dossier ; reprenez le même lien." }, { status: 503, headers: PRIVATE });
    }
  }
  if (rel === "revue") {
    // The client's page for one piece and one version (ADR-0247). Same guard as a publication;
    // the link itself is read again in La Barre's saved base, never taken from this request.
    if (request.method !== "POST") return message("Envoyez la pièce au client depuis sa fiche, dans La Barre.", 405);
    if (!["ADMIN", "OPERATOR"].includes(actor.role)) return Response.json({ code: "ROLE_REFUSED", quoi: "L’envoi au client est pris en charge par votre équipe." }, { status: 403, headers: PRIVATE });
    if (request.headers.get("origin") !== publicOrigin) return Response.json({ code: "ORIGIN_REFUSED", quoi: "Ouvrez La Barre pour envoyer cette pièce au client." }, { status: 403, headers: PRIVATE });
    if (!barreClientReviewEnabled()) return Response.json({ code: "CLIENT_REVIEW_CLOSED", quoi: "Le lien client n’est pas encore ouvert sur cette installation de La Fusée." }, { status: 503, headers: PRIVATE });
    try {
      if (Number(request.headers.get("content-length") || 0) > 2_048) return Response.json({ code: "TOO_LARGE", quoi: "Demande trop volumineuse." }, { status: 413, headers: PRIVATE });
      const text = await request.text();
      if (text.length > 2_048) return Response.json({ code: "TOO_LARGE", quoi: "Demande trop volumineuse." }, { status: 413, headers: PRIVATE });
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = null; }
      const input = barreRevueInput.safeParse(body);
      if (!input.success) return Response.json({ code: "REQUEST_INVALID", quoi: "Le lien à publier n’est pas reconnu." }, { status: 400, headers: PRIVATE });
      const published = await publishBarreRevue(input.data);
      return Response.json(published.body, { status: published.status, headers: PRIVATE });
    } catch {
      return Response.json({ code: "PUBLICATION_FAILED", quoi: "La page du client n’a pas été publiée. Le lien reste dans la pièce ; copiez-le de nouveau dans un instant." }, { status: 503, headers: PRIVATE });
    }
  }
  if (rel === "bilan") {
    // Same guard as a publication: write role, same origin, bounded body. The version
    // itself is re-read from La Barre's saved base, never taken from this request.
    if (request.method !== "POST") return message("Transmettez le bilan depuis l’écran de sa campagne.", 405);
    if (!["ADMIN", "OPERATOR"].includes(actor.role)) return Response.json({ code: "ROLE_REFUSED", quoi: "La transmission des bilans est prise en charge par votre équipe." }, { status: 403, headers: PRIVATE });
    if (request.headers.get("origin") !== publicOrigin) return Response.json({ code: "ORIGIN_REFUSED", quoi: "Ouvrez La Barre pour transmettre ce bilan." }, { status: 403, headers: PRIVATE });
    try {
      if (Number(request.headers.get("content-length") || 0) > 2_048) return Response.json({ code: "TOO_LARGE", quoi: "Demande trop volumineuse." }, { status: 413, headers: PRIVATE });
      const text = await request.text();
      if (text.length > 2_048) return Response.json({ code: "TOO_LARGE", quoi: "Demande trop volumineuse." }, { status: 413, headers: PRIVATE });
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = null; }
      const input = barreReviewInput.safeParse(body);
      if (!input.success) return Response.json({ code: "REQUEST_INVALID", quoi: "Le bilan à transmettre n’est pas reconnu." }, { status: 400, headers: PRIVATE });
      const received = await receiveBarreCampaignReview(input.data, actor);
      return Response.json(received.body, { status: received.status, headers: PRIVATE });
    } catch {
      return Response.json({ code: "RECEPTION_FAILED", quoi: "Le bilan n’a pas été reçu. Il reste dans La Barre ; transmettez-le de nouveau." }, { status: 503, headers: PRIVATE });
    }
  }
  // Expose the native application and its corpus, never repository/configuration or local disk helpers.
  const readable = rel === "index.html" || /^(app|styles|corpus|sources|documents)\//.test(rel) ||
    (rel.startsWith("assets/") && !rel.startsWith("assets/production/")) ||
    /^depots\/[a-zA-Z0-9._-]+\.json$/.test(rel);
  // Same media as La Barre's native server (servir.mjs, vignetteAutorisee): GIF and QuickTime films included.
  const writable = /^depots\/[a-zA-Z0-9._-]+\.json$/.test(rel) ||
    /^assets\/review\/[a-zA-Z0-9._/-]+\.(jpg|jpeg|png|webp|gif|mp4|webm|mov|m4v|pdf)$/i.test(rel);
  if (!readable || path.some((part) => part.startsWith(".") || /[%\\/\u0000-\u001f\u007f]/.test(part))) return message("Introuvable.", 404);
  if (!readOnly) {
    if (!["ADMIN", "OPERATOR"].includes(actor.role)) return message("L’enregistrement dans La Barre est pris en charge par votre équipe.", 403);
    if (!writable) return message("Écriture non autorisée à cette adresse.", 403);
    const origin = request.headers.get("origin");
    if (origin !== publicOrigin) return message("Ouvrez La Barre pour enregistrer ce travail.", 403);
  }
  if (!readOnly && /^depots\/[a-zA-Z0-9._-]+\.json$/.test(rel)) {
    // A saved base is attributed to the session: new entries are attested, existing attestations kept (ADR-0245).
    // Its delay runs while the body still arrives: a base's ten minutes, not one (barreRelayTimeout).
    try { return await saveBarreBase(request, path, actor, AbortSignal.any([request.signal, AbortSignal.timeout(barreRelayTimeout(rel))])); }
    catch { return message("La Barre est momentanément indisponible. Votre travail reste dans son outil d’origine.", 503); }
  }
  try {
    const target = barreUpstreamUrl(path);
    target.search = new URL(request.url).search;
    const headers = new Headers();
    for (const key of REQUEST_HEADERS) {
      const value = request.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
    // Native revision checks and byte streams stay in La Barre. Never forward session cookies.
    // The signal bounds the wait for the headers; the body carries the same deadline (barreRelayBody).
    const delay = barreRelayTimeout(rel), deadline = Date.now() + delay;
    const options: RequestInit & { duplex?: "half" } = {
      method: request.method, headers, redirect: "error", cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(delay)]),
      ...(!readOnly ? { body: request.body, duplex: "half" as const } : {}),
    };
    const upstream = await fetch(target, options);
    const responseHeaders = new Headers(PRIVATE);
    for (const key of READ_HEADERS) {
      const value = upstream.headers.get(key);
      if (value !== null) responseHeaders.set(key, value);
    }
    return new Response(request.method === "HEAD" ? null : barreRelayBody(upstream.body, deadline), { status: upstream.status, headers: responseHeaders });
  } catch {
    return message("La Barre est momentanément indisponible. Votre travail reste dans son outil d’origine.", 503);
  }
}

export const GET = serve;
export const HEAD = serve;
export const PUT = serve;
export const POST = serve;
