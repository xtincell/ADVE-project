import { barreUpstreamUrl } from "./barre-connection";

/**
 * La Barre’s engine: Codex, signed in once on La Barre's server with
 * the agency's ChatGPT account, reads a brand document or drafts a brand
 * platform from a mission's framing. La Barre answers these paths only to its
 * own machine or to this relay, which presents `BARRE_MOTEUR_TOKEN` as a
 * Bearer. The person never sees the token; the session and role are checked
 * here first.
 *
 * - `ingestion/etat` (GET): whether the engine is ready. Any team member.
 * - `ingestion/marque` (POST): starts a reading or a drafting, returns a task id
 *   at once (the work takes minutes). Write roles, same origin, 30 MB at most.
 * - `ingestion/tache/<id>` (GET): the task's result when it is done.
 * - `moteur/connexion` (GET, POST): signs the engine in with a one-time OpenAI
 *   device code. Administrators only: it binds the agency's account.
 */
export const BARRE_ENGINE_BODY_MAX = 30 * 1024 * 1024;
const PRIVATE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
const TASK = /^[a-f0-9-]{36}$/;

export function barreEngineSecret() {
  const secret = process.env.BARRE_MOTEUR_TOKEN ?? "";
  return secret.length >= 32 ? secret : null;
}

export type BarreEngineActor = { role: string };
export type BarreEnginePath = { upstream: string[]; method: "GET" | "POST"; admin: boolean };

/** The engine paths this relay knows, or null. Anything else stays with the generic rules. */
export function barreEnginePath(path: string[], method: string): BarreEnginePath | null {
  const rel = path.join("/");
  if (rel === "ingestion/etat" && method === "GET") return { upstream: ["ingestion", "etat"], method: "GET", admin: false };
  if (rel === "ingestion/marque" && method === "POST") return { upstream: ["ingestion", "marque"], method: "POST", admin: false };
  if (path.length === 3 && path[0] === "ingestion" && path[1] === "tache" && TASK.test(path[2]!) && method === "GET") {
    return { upstream: ["ingestion", "tache", path[2]!], method: "GET", admin: false };
  }
  if (rel === "moteur/connexion" && (method === "GET" || method === "POST")) return { upstream: ["moteur", "connexion"], method, admin: true };
  return null;
}

export function isBarreEnginePath(path: string[]) {
  const rel = path.join("/");
  return rel === "ingestion/etat" || rel === "ingestion/marque" || rel === "moteur/connexion" || (path[0] === "ingestion" && path[1] === "tache");
}

const json = (body: unknown, status: number) => Response.json(body, { status, headers: PRIVATE });

export async function relayBarreEngine(request: Request, path: string[], actor: BarreEngineActor, publicOrigin: string): Promise<Response> {
  const route = barreEnginePath(path, request.method);
  if (!route) return json({ ok: false, quoi: "Cette demande au moteur n’est pas reconnue." }, 404);
  const secret = barreEngineSecret();
  if (!secret) {
    if (route.upstream[1] === "etat") return json({ ok: false, raison: "Le moteur n’est pas encore relié à La Barre sur cette installation." }, 200);
    return json({ ok: false, quoi: "Le moteur n’est pas encore relié à La Barre sur cette installation." }, 503);
  }
  if (route.admin && actor.role !== "ADMIN") return json({ ok: false, quoi: "La connexion du moteur est réservée aux administrateurs." }, 403);
  if (route.method === "POST") {
    if (!["ADMIN", "OPERATOR"].includes(actor.role)) return json({ ok: false, quoi: "Le moteur est pris en charge par votre équipe." }, 403);
    if (request.headers.get("origin") !== publicOrigin) return json({ ok: false, quoi: "Ouvrez La Barre pour lancer le moteur." }, 403);
  }
  let body: ArrayBuffer | undefined;
  if (route.method === "POST") {
    if (Number(request.headers.get("content-length") || 0) > BARRE_ENGINE_BODY_MAX) return json({ ok: false, quoi: "Le document dépasse 20 Mo." }, 413);
    body = await request.arrayBuffer();
    if (body.byteLength > BARRE_ENGINE_BODY_MAX) return json({ ok: false, quoi: "Le document dépasse 20 Mo." }, 413);
  }
  try {
    const upstream = await fetch(barreUpstreamUrl(route.upstream), {
      method: route.method, redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + secret, "X-La-Barre": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body } : {}),
      // Every engine answer is immediate: a reading runs as a task on La Barre.
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
    });
    const text = await upstream.text();
    return new Response(text, { status: upstream.status, headers: { ...PRIVATE, "Content-Type": upstream.headers.get("content-type") || "application/json" } });
  } catch {
    return json({ ok: false, quoi: "Le moteur de La Barre ne répond pas. Réessayez dans un instant." }, 503);
  }
}
