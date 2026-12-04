import { PORTFOLIO_BARRE_INSTANCE } from "@/domain/portfolio-reference";

/** The configured agency corpus is not a grant to another company. */
export function canAccessBarre(actor: { role: string; operatorId: string | null }) {
  return actor.role === "ADMIN" || Boolean(actor.operatorId &&
    (process.env.PORTFOLIO_BARRE_OPERATOR_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean).includes(actor.operatorId));
}

/** Installation-controlled address, never a request parameter or a source reference. */
export function barreUpstreamUrl(path: string[]) {
  const configured = process.env.PORTFOLIO_BARRE_UPSTREAM;
  if (!configured) throw new Error("La connexion de votre équipe à La Barre reste à configurer.");
  const base = new URL(configured);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash ||
      path.some((part) => !part || part === "." || part === ".." || /[\\/\u0000-\u001f\u007f]/.test(part))) {
    throw new Error("La connexion à La Barre n’est pas valide.");
  }
  return new URL(path.map(encodeURIComponent).join("/"), base);
}

/**
 * Relay delay for a native path. An original (a review film, an animated GIF,
 * a BAT PDF) is read back by a video player or sent from a slow uplink: a
 * minute cuts it. So is a proof (the PDF of a delivery note, a signed BAT),
 * which La Barre accepts up to 24 MB. Only `assets/review/originaux/` and
 * `assets/review/preuves/` get a long delay. The team's route allows one hour
 * (La Barre's own reception delay). It fully applies to reading: a send is
 * first bounded by Next's Node server, which ends any request body still
 * arriving after 300 s (`requestTimeout`, not set by the standalone server),
 * and by the entry proxy's read timeout. A shared link has no session and only
 * reads, by ranges: ten minutes.
 *
 * A base (`depots/<name>.json`, up to 24 MB) is read whole by `fetch` on the
 * workstation, which does not resume a cut body the way a video player does:
 * the team's route gives it ten minutes (about 70 MB at 1 Mbit/s), not one.
 * A shared link never reads a base. Everything else keeps 60 s.
 */
export const BARRE_RELAY_TIMEOUT_MS = 60_000;
export const BARRE_ORIGINAL_TIMEOUT_MS = 3_600_000;
export const BARRE_SHARED_ORIGINAL_TIMEOUT_MS = 600_000;
export const BARRE_BASE_TIMEOUT_MS = 600_000;
export function barreRelayTimeout(rel: string, reader: "team" | "shared" = "team") {
  if (reader === "team" && /^depots\/[a-zA-Z0-9._-]+\.json$/.test(rel)) return BARRE_BASE_TIMEOUT_MS;
  if (!/^assets\/review\/(?:originaux|preuves)\/[^/]+$/.test(rel)) return BARRE_RELAY_TIMEOUT_MS;
  return reader === "shared" ? BARRE_SHARED_ORIGINAL_TIMEOUT_MS : BARRE_ORIGINAL_TIMEOUT_MS;
}

/**
 * A relayed body that ends at the relay's deadline, whatever happens to the
 * signal given to `fetch`. What was seen, not explained: in the Chrome recette
 * of 2 December, a shared film relayed with a 4 s delay kept streaming for
 * 13.1 s; a probe under Node 22.20 with a forced collection between reads saw
 * none of six relays cut (one of one without the collection); three later
 * probes of the same form (undici alone, behind an HTTP server, under memory
 * pressure) cut every time. The cause is not established, and this bound does
 * not depend on it. The signal still bounds the wait for the headers; the body
 * carries its own timer. At `deadline` the upstream reader is cancelled and the
 * response ends in error; a reader that goes away cancels it.
 */
export function barreRelayBody(body: ReadableStream<Uint8Array> | null, deadline: number): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const end = () => { ended = true; clearTimeout(timer); };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        if (ended) return;
        end();
        const reason = new DOMException("La Barre did not answer within the relay delay.", "TimeoutError");
        controller.error(reason);
        reader.cancel(reason).catch(() => undefined);
      }, Math.max(0, deadline - Date.now()));
      // The server keeps running anyway; an unread body must not hold a test or a shutdown for an hour.
      (timer as { unref?: () => void }).unref?.();
    },
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); }
      catch (error) { if (!ended) { end(); controller.error(error); } return; }
      if (ended) return;
      if (chunk.done) { end(); controller.close(); }
      else controller.enqueue(chunk.value);
    },
    cancel(reason) { end(); return reader.cancel(reason); },
  });
}

/**
 * The client review link (ADR-0247): La Fusée relays a client's answer to La Barre's
 * native server (`POST /revue-client/reponse`) with this machine secret, the same on
 * both sides. Below 32 characters it is absent: La Fusée does not declare the
 * capability, and the native route stays closed (503) on its side. Order: the native
 * server first, then the secret on both applications, then this declaration.
 */
export const BARRE_CLIENT_REVIEW = "CLIENT_REVIEW_V1" as const;
export function barreReviewSecret() {
  const secret = process.env.BARRE_REVUE_TOKEN ?? "";
  return secret.length >= 32 ? secret : null;
}
export const barreClientReviewEnabled = () => barreReviewSecret() !== null;

/** Business source identity stays stable across a deployment's restoration. */
export function barreBinding() {
  const instance = process.env.PORTFOLIO_BARRE_INSTANCE ?? PORTFOLIO_BARRE_INSTANCE;
  const depot = process.env.PORTFOLIO_BARRE_DEPOT ?? "beignet-paradise.json";
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(instance) ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}\.json$/.test(depot)) {
    throw new Error("L’identité de la connexion à La Barre n’est pas valide.");
  }
  return { instance, depot };
}
