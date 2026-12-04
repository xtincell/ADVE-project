import { z } from "zod";
import { asRow, asRows, asText } from "@/domain/portfolio-barre";
import { barreUpstreamUrl } from "./barre-connection";
import { readBarreSnapshot } from "./workspace";

export { BARRE_CLIENT_REVIEW, barreClientReviewEnabled } from "./barre-connection";

/**
 * Le lien de revue client de La Barre (ADR-0247, chantier S2b de l’audit d’adoption).
 *
 * Le client n’a pas de compte : il ouvre une pièce, dans la version que l’agence
 * lui envoie, depuis un lien. Le droit est écrit par le poste dans la base de La
 * Barre (`projets[].livrables[].liensRevue[]`) ; La Fusée le relit à chaque requête
 * publique, publie la page de la pièce sur le serveur natif
 * (`assets/review/revue/<jeton>.json`), la sert sous `/la-barre/revue/<jeton>/`,
 * et relaie la réponse du client au serveur natif (`POST /revue-client/reponse`,
 * en Bearer `BARRE_REVUE_TOKEN`). Contrat : branche La Barre
 * `adoption/22-boucle-client-natif` (README, « POST /revue-client/reponse »).
 */

const TOKEN = /^[a-f0-9]{24}$/;
const LINK_DAYS = 30;
const DAY = 86_400_000;

// ————————————————————— The grant, read in La Barre's base —————————————————————

type Row = Record<string, unknown>;
export type BarreReviewGrant = {
  state: "active" | "revoked" | "expired";
  project: Row; livrable: Row; link: Row;
  token: string; version: number; expiresAt: string;
};
export type BarreReviewGrantResult = BarreReviewGrant | { state: "unknown" } | { state: "ambiguous" };

const time = (value: unknown) => { const t = Date.parse(asText(value)); return Number.isFinite(t) ? t : null; };

/**
 * Where a review token lives: one link of one piece, `portee: "revue"`. A token
 * written on two pieces is ambiguous, never a first match. The link's expiry is
 * the one it carries, held to 30 days after its creation whatever is written.
 */
export function barreRevueGrant(data: unknown, token: string, now = Date.now()): BarreReviewGrantResult {
  if (!TOKEN.test(token)) return { state: "unknown" };
  const found: Array<{ project: Row; livrable: Row; link: Row }> = [];
  for (const project of asRows(asRow(data).projets))
    for (const livrable of asRows(project.livrables))
      for (const link of asRows(livrable.liensRevue))
        if (link.jeton === token) found.push({ project, livrable, link });
  if (found.length > 1) return { state: "ambiguous" };
  const hit = found[0];
  if (!hit || hit.link.portee !== "revue") return { state: "unknown" };
  const version = hit.link.version;
  const created = time(hit.link.cree_le), written = time(hit.link.expire_le);
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || created === null || written === null) return { state: "unknown" };
  const expires = Math.min(written, created + LINK_DAYS * DAY);
  const state = hit.link.revoque_le ? "revoked" : expires <= now ? "expired" : "active";
  return { state, ...hit, token, version, expiresAt: new Date(expires).toISOString() };
}

// ————————————————————— What the client sees —————————————————————

const MEDIA_FILE = /^assets\/review\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:jpe?g|png|webp|gif|mp4|webm|mov|m4v|pdf)$/i;
const VIDEO = /\.(?:mp4|webm|mov|m4v)$/i;
const PDF = /\.pdf$/i;

/**
 * A review file the client may read: under `assets/review/`, an image, a film or a PDF,
 * never a published edition (`partage/`, `revue/`), a proof (`preuves/`), a production
 * master or an SVG. Null otherwise.
 */
export function barreReviewMediaPath(raw: unknown): string | null {
  const path = asText(raw);
  if (!MEDIA_FILE.test(path) || path.split("/").some((part) => part.startsWith(".")) ||
      /^assets\/review\/(?:partage|revue|preuves)\//.test(path)) return null;
  return path;
}

export type BarreReviewMedia =
  | { type: "image"; src: string }
  | { type: "video"; src: string; affiche?: string }
  | { type: "pages"; pages: string[] }
  | { type: "pdf"; src: string };

const VISUAL_FIELDS = ["vignette", "review", "hd", "original", "pages"] as const;
type Visual = Partial<Record<(typeof VISUAL_FIELDS)[number], unknown>>;

/** Like La Barre's IMAGE.source: a review film first, then the HD render of its own thumbnail, the review render, the thumbnail. */
function visualSource(v: Visual) {
  const review = asText(v.review), vignette = asText(v.vignette), hd = asText(v.hd);
  if (VIDEO.test(review)) return review;
  if (hd && /\.jpe?g$/i.test(vignette) && hd === vignette.replace(/\.jpe?g$/i, "-hd.jpg") && hd !== vignette) return hd;
  return review || vignette || null;
}

/** A visual's media for the page, its files checked one by one; a base64 image left in the base is not sent. */
export function barreReviewMedia(v: Visual | null): BarreReviewMedia | null {
  if (!v) return null;
  const pages = Array.isArray(v.pages) ? v.pages.map(barreReviewMediaPath) : [];
  if (pages.length && pages.length <= 200 && pages.every((p): p is string => p !== null && !VIDEO.test(p) && !PDF.test(p)))
    return { type: "pages", pages };
  const src = barreReviewMediaPath(visualSource(v));
  if (!src) return null;
  if (VIDEO.test(src)) {
    const poster = barreReviewMediaPath(v.vignette);
    return poster && !VIDEO.test(poster) && !PDF.test(poster) ? { type: "video", src, affiche: poster } : { type: "video", src };
  }
  return PDF.test(src) ? { type: "pdf", src } : { type: "image", src };
}

const entryNumber = (v: Row) => { const n = Number(v.n || v.numero); return Number.isSafeInteger(n) && n > 0 ? n : null; };
/** La Barre's VERSIONS.numero: the piece's version, or the one after its last closure. */
function currentVersion(l: Row) {
  let n = Number(l.version) || 1;
  for (const v of asRows(l.versions)) { const k = entryNumber(v); if (k && v.close_le && k + 1 > n) n = k + 1; }
  return n;
}
const pick = (o: Row): Visual => Object.fromEntries(VISUAL_FIELDS.map((k) => [k, o[k]]));
const sameVisual = (a: Visual, b: Visual) => visualSource(a) !== null && visualSource(a) === visualSource(b);

/**
 * The visual of version n, as La Barre shows it (VERSIONS.visuelDe): the current
 * version shows the piece's own visual, unless it was posted after that version's
 * decision without the version receiving it (it then belongs to the next one); an
 * older version shows what its entries kept (`visuel`, written by La Barre since
 * versions are stacked, then the state a closure photographed). Null when nothing
 * was kept: the agency is told, the client never sees another version's file.
 */
export function barreReviewVisual(l: Row, n: number): BarreReviewMedia | null {
  const entries = asRows(l.versions).filter((v) => entryNumber(v) === n);
  const kept = entries.filter((v) => Object.prototype.hasOwnProperty.call(v, "visuel") && !asRow(v.visuel).nonGarde)
    .map((v) => pick(asRow(v.visuel))).reverse();
  if (n === currentVersion(l)) {
    const live = pick(l);
    if (visualSource(live)) {
      const decided = entries.filter((v) => v.verdict && time(v.juge_le) !== null).pop();
      const file = decided ? asRows(l.fichiers).filter((f) => f.emplacement && (f.emplacement === live.vignette || f.emplacement === live.review)).pop() : undefined;
      const postedAfter = decided && file && (time(file.quand) ?? -Infinity) > time(decided.juge_le)!;
      if (!postedAfter || kept.some((v) => sameVisual(v, live))) return barreReviewMedia(live);
    }
  }
  for (const v of [...kept, ...entries.filter((e) => !Object.prototype.hasOwnProperty.call(e, "visuel")).map((e) => pick(asRow(e.etat))).reverse()]) {
    const media = barreReviewMedia(v);
    if (media) return media;
  }
  return null;
}

/** La Barre's KV.titre: a name the tool composed from codes reads as support, market and brand; a name the team wrote stays. */
export function barreReviewTitle(base: unknown, l: Row) {
  const nom = asText(l.nom).trim();
  const market = l.marche ? asRows(asRow(base).marches).find((m) => m.id === l.marche) : undefined;
  const support = l.support ? asRows(asRow(base).supports).find((s) => s.id === l.support) : undefined;
  const brand = asText(asRow(l.kv).marque).trim();
  const code = asText(market?.code);
  let rest: string | null = null;
  const master = /^KV master commun(?: · (.+))?$/.exec(nom);
  if (master) rest = master[1] ?? "";
  else if (nom && market && code) {
    for (const prefix of ["KV", asText(support?.nom), asText(support?.code)].filter(Boolean)) {
      const start = `${prefix} · ${code}`;
      if (nom === start) { rest = ""; break; }
      if (nom.startsWith(`${start} · `)) { rest = nom.slice(start.length + 3); break; }
    }
  }
  const head = asText(support?.nom) || "Key visual";
  const composed = (market ? `${head} — ${asText(market.nom) || code}` : `${head} master`) + ((rest || brand) ? ` · ${rest || brand}` : "");
  const title = rest === null ? nom : composed;
  // La Barre keeps « — » and « · » with the word after them.
  return (title || "La pièce").replace(/ — /g, " — ").replace(/ · /g, " · ").slice(0, 300);
}

const coordinate = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v * 10) / 10 : undefined;

/**
 * The remarks already sent through this link on this version, read only: the
 * annotations `source: "lien"` of version n that one of this link's answers wrote.
 * Text, place, page, moment and date only: no author, identifier or address.
 */
export function barreReviewPoints(l: Row, n: number, token: string) {
  const ids = new Set<unknown>(), answers = new Set<unknown>();
  for (const v of asRows(l.versions)) {
    if (entryNumber(v) !== n) continue;
    for (const r of asRows(v.reponsesClient)) {
      if (r.lienRevue !== token) continue;
      if (typeof r.reponseId === "string") answers.add(r.reponseId);
      for (const id of Array.isArray(r.annotations) ? r.annotations : []) ids.add(id);
    }
  }
  return asRows(l.annotations).filter((a) => a.source === "lien" && Number(a.version) === n && (ids.has(a.id) || answers.has(a.reponseId)))
    .flatMap((a) => {
      const texte = asText(a.texte).trim().slice(0, 2_000);
      if (!texte) return [];
      const x = coordinate(a.x), y = coordinate(a.y);
      const instant = typeof a.instant === "number" && Number.isFinite(a.instant) && a.instant >= 0 && a.instant <= 86_400 ? a.instant : undefined;
      const page = Number.isSafeInteger(a.page) && (a.page as number) >= 1 && (a.page as number) <= 1_000 ? a.page as number : undefined;
      const quand = time(a.quand) !== null ? new Date(time(a.quand)!).toISOString() : undefined;
      return [{ texte, ...(x !== undefined && y !== undefined ? { x, y } : {}), ...(page ? { page } : {}),
        ...(instant !== undefined ? { instant } : {}), ...(quand ? { quand } : {}) }];
    }).slice(-300);
}

// ————————————————————— The published page —————————————————————

const mediaFile = z.string().refine((path) => barreReviewMediaPath(path) === path);
const packetMedia = z.discriminatedUnion("type", [
  z.object({ type: z.literal("image"), src: mediaFile }).strict(),
  z.object({ type: z.literal("video"), src: mediaFile, affiche: mediaFile.optional() }).strict(),
  z.object({ type: z.literal("pages"), pages: z.array(mediaFile).min(1).max(200) }).strict(),
  z.object({ type: z.literal("pdf"), src: mediaFile }).strict(),
]);
const packetPoint = z.object({
  texte: z.string().min(1).max(2_000), x: z.number().min(0).max(100).optional(), y: z.number().min(0).max(100).optional(),
  page: z.number().int().min(1).max(1_000).optional(), instant: z.number().min(0).max(86_400).optional(), quand: z.string().datetime().optional(),
}).strict();
/** The fields La Barre's page reads (app/revue-client.js), and no other: the page is public. */
export const barreReviewPacket = z.object({
  schema: z.literal(1), titre: z.string().min(1).max(300), projet: z.string().min(1).max(300).optional(), agence: z.string().min(1).max(120).optional(),
  version: z.number().int().min(1), expire_le: z.string().datetime(), media: packetMedia, points: z.array(packetPoint).max(300).optional(),
}).strict();
export type BarreReviewPacket = z.infer<typeof barreReviewPacket>;

const packetPath = (token: string) => ["assets", "review", "revue", `${token}.json`];

async function readPacket(token: string) {
  const response = await fetch(barreUpstreamUrl(packetPath(token)), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("La page de la pièce n’a pas pu être relue.");
  const parsed = barreReviewPacket.safeParse(await response.json().catch(() => null));
  return { packet: parsed.success ? parsed.data : null, etag: response.headers.get("etag") };
}

export const barreRevueInput = z.object({
  projectId: z.string().min(1).max(100), livrableId: z.string().min(1).max(100),
  jeton: z.string().regex(TOKEN), version: z.number().int().min(1),
}).strict();
export type BarreRevueResponse = { status: number; body: Record<string, unknown> };
const refusal = (status: number, code: string, quoi: string): BarreRevueResponse => ({ status, body: { code, quoi } });

/**
 * Publish the page of one piece for its client. La Barre has written its base
 * first; the link is read again there, never taken from the request: unique, of
 * this piece and version, neither revoked nor expired. A revoked token is never
 * published again. The page is written conditionally on the native server
 * (`If-None-Match: *`, then `If-Match`), like a shared document.
 */
export async function publishBarreRevue(input: z.infer<typeof barreRevueInput>): Promise<BarreRevueResponse> {
  const source = await readBarreSnapshot({ fresh: true });
  const grant = barreRevueGrant(source.data, input.jeton);
  if (grant.state === "unknown") return refusal(404, "LINK_UNKNOWN", "Ce lien n’est pas encore enregistré dans La Barre. Enregistrez la pièce, puis copiez de nouveau le lien.");
  if (grant.state === "ambiguous") return refusal(409, "LINK_AMBIGUOUS", "Ce lien est écrit sur plusieurs pièces. Créez-en un nouveau depuis la pièce.");
  if (grant.project.id !== input.projectId || grant.livrable.id !== input.livrableId || grant.version !== input.version)
    return refusal(409, "LINK_MISMATCH", "Ce lien ne correspond pas à cette pièce ou à cette version. Rechargez la pièce, puis copiez de nouveau le lien.");
  if (grant.state === "revoked") return refusal(410, "LINK_REVOKED", "Ce lien a été révoqué. Créez-en un nouveau depuis la pièce.");
  if (grant.state === "expired") return refusal(410, "LINK_EXPIRED", "Ce lien a expiré. Créez-en un nouveau depuis la pièce.");
  const media = barreReviewVisual(grant.livrable, grant.version);
  if (!media) return refusal(409, "VISUAL_MISSING", `La V${grant.version} n’a pas de visuel que le client puisse ouvrir. Déposez-le dans la pièce, puis copiez de nouveau le lien.`);
  const project = asText(grant.project.nom).trim().slice(0, 300);
  const agency = typeof asRow(source.data).maison === "string" ? asText(asRow(source.data).maison).trim().slice(0, 120) : "";
  const packet: BarreReviewPacket = barreReviewPacket.parse({
    schema: 1, titre: barreReviewTitle(source.data, grant.livrable), ...(project ? { projet: project } : {}), ...(agency ? { agence: agency } : {}),
    version: grant.version, expire_le: grant.expiresAt, media, points: barreReviewPoints(grant.livrable, grant.version, grant.token),
  });
  const url = `/la-barre/revue/${grant.token}/piece`;
  // One retry: a page written meanwhile by another publication of the same link.
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await readPacket(grant.token);
    const response = await fetch(barreUpstreamUrl(packetPath(grant.token)), {
      method: "PUT", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", ...(before?.etag ? { "If-Match": before.etag } : { "If-None-Match": "*" }) },
      body: JSON.stringify(packet),
    });
    if (response.status === 409 && attempt === 0) continue;
    if (!response.ok) break;
    const written = asRow(await response.json().catch(() => ({})));
    return { status: 200, body: { url, version: grant.version, expire_le: grant.expiresAt, ...(written.dejaRecu ? { dejaRecu: true } : {}) } };
  }
  throw new Error("La page du client n’a pas été reçue par La Barre.");
}
