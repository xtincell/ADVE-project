/**
 * Le lien de revue client de La Barre (ADR-0247, chantier S2b de l’audit d’adoption).
 *
 * Le contrat est celui de La Barre `adoption/22-boucle-client-natif` : le poste écrit
 * le droit dans sa base (`l.liensRevue[]`), puis demande la publication (POST
 * `/la-barre/revue`) ; le client ouvre `/la-barre/revue/<jeton>/piece` sans compte,
 * et sa réponse est relayée au serveur natif (`POST /revue-client/reponse`, Bearer).
 * Le serveur natif est simulé ici par `fetch` ; la base, par `readBarreSnapshot`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), actor: vi.fn(), snapshot: vi.fn(), nodes: vi.fn(), access: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: mocks.auth }));
vi.mock("@/server/services/operator-isolation", () => ({ getOperatorContext: mocks.actor, canAccessStrategy: mocks.access }));
vi.mock("@/lib/db", () => ({ db: { brandNode: { findMany: mocks.nodes }, pillar: { findMany: vi.fn() } } }));
vi.mock("@/server/services/brand-node/workspace", () => ({ readBarreSnapshot: mocks.snapshot }));
import { POST } from "@/app/la-barre/[[...path]]/route";
import { getBarreBrandContext } from "@/server/services/brand-node/barre-context";
import { barreReviewMediaPath, barreReviewPoints, barreReviewTitle, barreReviewVisual, barreRevueGrant } from "@/server/services/brand-node/barre-revue";

type Row = Record<string, unknown>;
const ORIGIN = "https://workspace.example";
const SECRET = "s".repeat(40);
const TOKEN = "9f".repeat(12);
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const NOW = Date.now();
const CREATED = iso(NOW - DAY);
const EXPIRES = iso(NOW + 29 * DAY);

/** A fictitious base: one project, one piece in V2 with its link, the V1 kept, one answer already received through the link. */
function base(link: Row = {}, piece: Row = {}): Row {
  return {
    marques: [], clients: [], campagnes: [], sku: [], assets: [], maison: "Agence de recette",
    marches: [{ id: "M-gh", code: "GH", nom: "Ghana" }], supports: [{ id: "S-kv", nom: "Key visual", code: "KV" }],
    projets: [{ id: "PRO-1", nom: "Lancement de recette", livrables: [{
      id: "L-1", nom: "KV · GH · Orvelle", marche: "M-gh", support: "S-kv", kv: { marque: "Orvelle" }, version: 2,
      vignette: "assets/review/livrables/L-1-b.jpg", hd: "assets/review/livrables/L-1-b-hd.jpg",
      versions: [
        { n: 1, soumis_le: iso(Date.now() - 5 * DAY), verdict: "retour", juge_le: iso(Date.now() - 4 * DAY), visuel: { vignette: "assets/review/livrables/L-1-a.jpg" } },
        { n: 2, soumis_le: CREATED, verdict: null, visuel: { vignette: "assets/review/livrables/L-1-b.jpg", hd: "assets/review/livrables/L-1-b-hd.jpg" },
          reponsesClient: [{ id: "RC-1", reponseId: "11111111-1111-4111-8111-111111111111", lienRevue: TOKEN, version: 2, decision: "modifs",
            texte: "", auteurLibre: "Client de recette", recu_le: CREATED, feedback: "FB-1", annotations: ["AN-1"], versionDepassee: false }] },
      ],
      liensRevue: [{ id: `LR-${TOKEN}`, jeton: TOKEN, version: 2, cree_le: CREATED, cree_par: "Chef de projet de recette", expire_le: EXPIRES,
        revoque_le: null, destinataire: { nom: "Client de recette", canal: "whatsapp" }, portee: "revue", ...link }],
      annotations: [
        { id: "AN-1", x: 12.34, y: 40, texte: " Le fond plus clair ", auteur: null, auteurLibre: "Client de recette", source: "lien", version: 2,
          reponseId: "11111111-1111-4111-8111-111111111111", quand: CREATED, statut: "aTraiter" },
        { id: "AN-2", x: 50, y: 50, texte: "Remarque interne de l’agence", auteur: "PE-1", version: 2, quand: CREATED },
        { id: "AN-3", x: 5, y: 5, texte: "Remarque d’un autre lien", source: "lien", version: 2, reponseId: "22222222-2222-4222-8222-222222222222", quand: CREATED },
        { id: "AN-4", x: 5, y: 5, texte: "Sur la V1", source: "lien", version: 1, reponseId: "11111111-1111-4111-8111-111111111111", quand: CREATED },
      ],
      fichiers: [], ...piece,
    }] }],
    attentes: [{ quoi: "Réponse du client", objet: "L-1", destinataire: null, destinataireLibre: "Client de recette", lienRevue: TOKEN, resolu_le: null }],
    feedbacks: [], journal: [],
  };
}
const piece = (data: Row) => ((data.projets as Row[])[0]!.livrables as Row[])[0]!;

/** La Barre's native server, as far as these routes reach it. */
const native = {
  packets: new Map<string, string>(),
  answer: (_body: Row): { status: number; body: Row } => ({ status: 200, body: { ok: true, recu_le: "2026-12-04T10:00:00.000Z", versionDepassee: false, attentesCloses: 1, revision: '"base-2"' } }),
  calls: [] as Array<{ path: string; method: string; headers: Headers; body?: string }>,
  down: false,
};
const etag = (text: string) => `"${text.length}-${[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}"`;
async function nativeFetch(target: URL | string, init: RequestInit = {}) {
  const url = new URL(String(target));
  const path = decodeURIComponent(url.pathname.slice(1));
  const method = init.method ?? "GET";
  const headers = new Headers(init.headers);
  const body = typeof init.body === "string" ? init.body : undefined;
  native.calls.push({ path, method, headers, body });
  if (native.down) throw new TypeError("fetch failed");
  const packet = /^assets\/review\/revue\/([a-f0-9]{24})\.json$/.exec(path);
  if (packet) {
    const saved = native.packets.get(packet[1]!);
    if (method === "GET") return saved ? new Response(saved, { headers: { "Content-Type": "application/json", ETag: etag(saved) } }) : new Response("Introuvable", { status: 404 });
    if (saved && saved === body) return Response.json({ ok: true, dejaRecu: true, revision: etag(saved) });
    if (saved ? headers.get("if-match") !== etag(saved) : headers.get("if-none-match") !== "*") return Response.json({ ok: false, code: "REVISION_DEPASSEE" }, { status: 409 });
    native.packets.set(packet[1]!, body!);
    return Response.json({ ok: true, octets: body!.length, revision: etag(body!) });
  }
  if (path === "revue-client/reponse") {
    const r = native.answer(JSON.parse(body ?? "{}"));
    return Response.json(r.body, { status: r.status });
  }
  if (/^(app|styles)\//.test(path)) return new Response(`/* ${path} */`, { headers: { "Content-Type": "application/octet-stream", ETag: '"code"' } });
  if (path.startsWith("assets/review/livrables/")) {
    const range = headers.get("range");
    return range ? new Response("JPEG", { status: 206, headers: { "Content-Type": "image/jpeg", "Content-Range": "bytes 0-3/40", "Accept-Ranges": "bytes" } })
      : new Response("JPEG-COMPLET", { headers: { "Content-Type": "image/jpeg", "Accept-Ranges": "bytes", "X-Interne": "non" } });
  }
  return new Response("Introuvable", { status: 404 });
}

let data: Row;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PORTFOLIO_BARRE_OPERATOR_IDS", "agency-a");
  vi.stubEnv("PORTFOLIO_BARRE_UPSTREAM", "http://private-barre:3000");
  vi.stubEnv("AUTH_URL", ""); vi.stubEnv("NEXTAUTH_URL", "");
  vi.stubEnv("BARRE_REVUE_TOKEN", SECRET);
  vi.stubGlobal("fetch", vi.fn(nativeFetch));
  native.packets.clear(); native.calls = []; native.down = false;
  native.answer = () => ({ status: 200, body: { ok: true, recu_le: "2026-12-04T10:00:00.000Z", versionDepassee: false, attentesCloses: 1, revision: '"base-2"' } });
  data = base();
  mocks.snapshot.mockImplementation(async () => ({ data, etag: '"base-1"' }));
  mocks.auth.mockResolvedValue({ user: { id: "actor-a" } });
  mocks.actor.mockResolvedValue({ userId: "actor-a", role: "OPERATOR", operatorId: "agency-a" });
  mocks.nodes.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const ask = (body: unknown = { projectId: "PRO-1", livrableId: "L-1", jeton: TOKEN, version: 2 }, headers: Record<string, string> = { origin: ORIGIN }) =>
  POST(new Request(`${ORIGIN}/la-barre/revue`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers }),
    { params: Promise.resolve({ path: ["revue"] }) });
const publish = async () => expect((await ask()).status).toBe(200);

describe("le droit du lien, relu dans la base de La Barre", () => {
  it("trouve un lien unique, de portée « revue », et garde trente jours au plus après sa création", () => {
    const grant = barreRevueGrant(data, TOKEN);
    expect(grant).toMatchObject({ state: "active", version: 2, token: TOKEN, expiresAt: EXPIRES });
    expect((grant as { livrable: Row }).livrable.id).toBe("L-1");
    const longer = barreRevueGrant(base({ expire_le: iso(Date.now() + 365 * DAY) }), TOKEN);
    expect(longer).toMatchObject({ state: "active", expiresAt: iso(Date.parse(CREATED) + 30 * DAY) });
  });

  it("refuse un jeton mal formé, un lien sans portée « revue », sans version ou sans date, et un jeton écrit deux fois", () => {
    expect(barreRevueGrant(data, "../../depots/base")).toEqual({ state: "unknown" });
    expect(barreRevueGrant(data, TOKEN.toUpperCase())).toEqual({ state: "unknown" });
    expect(barreRevueGrant(data, "a".repeat(24))).toEqual({ state: "unknown" });
    for (const link of [{ portee: "document" }, { portee: undefined }, { version: "2" }, { version: 0 }, { cree_le: null }, { expire_le: "bientôt" }])
      expect(barreRevueGrant(base(link), TOKEN)).toEqual({ state: "unknown" });
    const twice = base();
    (twice.projets as Row[]).push({ id: "PRO-2", livrables: [{ id: "L-9", liensRevue: piece(base()).liensRevue }] });
    expect(barreRevueGrant(twice, TOKEN)).toEqual({ state: "ambiguous" });
  });

  it("dit un lien révoqué ou expiré, sans jamais le rendre actif", () => {
    expect(barreRevueGrant(base({ revoque_le: CREATED }), TOKEN).state).toBe("revoked");
    expect(barreRevueGrant(base({ expire_le: iso(Date.now() - 1) }), TOKEN).state).toBe("expired");
    expect(barreRevueGrant(base({ cree_le: iso(Date.now() - 31 * DAY), expire_le: iso(Date.now() + DAY) }), TOKEN).state).toBe("expired");
  });
});

describe("ce que la page montre au client", () => {
  it("montre le visuel de la version du lien, comme La Barre le montre", () => {
    expect(barreReviewVisual(piece(data), 2)).toEqual({ type: "image", src: "assets/review/livrables/L-1-b-hd.jpg" });
    expect(barreReviewVisual(piece(data), 1)).toEqual({ type: "image", src: "assets/review/livrables/L-1-a.jpg" });
    expect(barreReviewVisual(piece(data), 3)).toBeNull();
    const film = { version: 1, versions: [], review: "assets/review/originaux/L-1-f.mov", vignette: "assets/review/vignettes/L-1-f.jpg" };
    expect(barreReviewVisual(film, 1)).toEqual({ type: "video", src: "assets/review/originaux/L-1-f.mov", affiche: "assets/review/vignettes/L-1-f.jpg" });
    expect(barreReviewVisual({ version: 1, review: "assets/review/originaux/L-1-g.gif", vignette: "assets/review/originaux/L-1-g.gif" }, 1))
      .toEqual({ type: "image", src: "assets/review/originaux/L-1-g.gif" });
    expect(barreReviewVisual({ version: 1, vignette: "assets/review/originaux/L-1-bat.pdf" }, 1)).toEqual({ type: "pdf", src: "assets/review/originaux/L-1-bat.pdf" });
    expect(barreReviewVisual({ version: 1, vignette: "x.jpg", pages: ["assets/review/apercus/p1.jpg", "assets/review/apercus/p2.jpg"] }, 1))
      .toEqual({ type: "pages", pages: ["assets/review/apercus/p1.jpg", "assets/review/apercus/p2.jpg"] });
    // An HD render that is not its thumbnail's is ignored, as in La Barre (IMAGE.hd).
    expect(barreReviewVisual({ version: 1, vignette: "assets/review/livrables/a.jpg", hd: "assets/review/livrables/autre-hd.jpg" }, 1))
      .toEqual({ type: "image", src: "assets/review/livrables/a.jpg" });
  });

  it("ne montre pas comme le sien un visuel posé après la décision de la version", () => {
    const later = { ...piece(base()), version: 1, vignette: "assets/review/livrables/L-1-c.jpg", hd: undefined,
      versions: [{ n: 1, soumis_le: CREATED, verdict: "retour", juge_le: iso(Date.now() - DAY / 2), visuel: { vignette: "assets/review/livrables/L-1-a.jpg" } }],
      fichiers: [{ type: "asset", emplacement: "assets/review/livrables/L-1-c.jpg", quand: iso(Date.now()) }] };
    expect(barreReviewVisual(later, 1)).toEqual({ type: "image", src: "assets/review/livrables/L-1-a.jpg" });
  });

  it.each(["data:image/jpeg;base64,AAAA", "assets/production/master.jpg", "assets/review/preuves/bl.pdf", "assets/review/partage/x.json",
    "assets/review/revue/x.jpg", "assets/review/livrables/logo.svg", "assets/review/../../depots/base.jpg", "assets/review/.cache/a.jpg",
    "/la-barre/assets/review/livrables/a.jpg", "https://cdn.invalid/a.jpg", "assets/review/a.jpg", "depots/beignet-paradise.json"])(
    "n’envoie jamais au client le fichier %s", (path) => {
      expect(barreReviewMediaPath(path)).toBeNull();
      expect(barreReviewVisual({ version: 1, vignette: path }, 1)).toBeNull();
    });

  it("compose le titre de la pièce comme La Barre, et garde un nom écrit par l’équipe", () => {
    expect(barreReviewTitle(data, piece(data))).toBe("Key visual — Ghana · Orvelle");
    expect(barreReviewTitle(data, { nom: "Affiche du lancement" })).toBe("Affiche du lancement");
    expect(barreReviewTitle(data, { nom: "KV master commun · Orvelle" })).toBe("Key visual master · Orvelle");
    expect(barreReviewTitle(data, {})).toBe("La pièce");
  });

  it("ne rend que les remarques envoyées par ce lien sur cette version, sans auteur ni identifiant", () => {
    expect(barreReviewPoints(piece(data), 2, TOKEN)).toEqual([{ texte: "Le fond plus clair", x: 12.3, y: 40, quand: CREATED }]);
    expect(barreReviewPoints(piece(data), 2, "a".repeat(24))).toEqual([]);
  });
});

describe("POST /la-barre/revue : le poste publie la page du client", () => {
  it("relit le lien dans la base, écrit la page en création conditionnelle et rend son adresse", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: `/la-barre/revue/${TOKEN}/piece`, version: 2, expire_le: EXPIRES });
    expect(mocks.snapshot).toHaveBeenCalledWith({ fresh: true });
    const put = native.calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe(`assets/review/revue/${TOKEN}.json`);
    expect([put.headers.get("if-none-match"), put.headers.get("if-match"), put.headers.get("content-type")]).toEqual(["*", null, "application/json"]);
    const packet = JSON.parse(put.body!);
    expect(packet).toEqual({ schema: 1, titre: "Key visual — Ghana · Orvelle", projet: "Lancement de recette", agence: "Agence de recette",
      version: 2, expire_le: EXPIRES, media: { type: "image", src: "assets/review/livrables/L-1-b-hd.jpg" },
      points: [{ texte: "Le fond plus clair", x: 12.3, y: 40, quand: CREATED }] });
    // Public page: no identifier, person, channel or address of the base.
    expect(put.body).not.toMatch(/PRO-1|L-1"|LR-|RC-|AN-|FB-|cree_par|destinataire|Chef de projet|whatsapp|Remarque interne|@/);
  });

  it("remplace la page avec la version lue, et reconnaît une page déjà reçue", async () => {
    await publish();
    data = base({}, { vignette: "assets/review/livrables/L-1-d.jpg", hd: undefined });
    await publish();
    const puts = native.calls.filter((c) => c.method === "PUT");
    expect(puts[1]!.headers.get("if-match")).toMatch(/^"/);
    expect(JSON.parse(native.packets.get(TOKEN)!).media).toEqual({ type: "image", src: "assets/review/livrables/L-1-d.jpg" });
    expect(await (await ask()).json()).toMatchObject({ dejaRecu: true });
  });

  it("refuse avant toute écriture : rôle de lecture, autre origine, demande illisible ou trop lourde, lien fermé ici", async () => {
    mocks.actor.mockResolvedValueOnce({ userId: "actor-a", role: "USER", operatorId: "agency-a" });
    expect(await (await ask()).json()).toMatchObject({ code: "ROLE_REFUSED" });
    expect((await ask(undefined, { origin: "https://other.example" })).status).toBe(403);
    expect((await ask({ projectId: "PRO-1", livrableId: "L-1", jeton: "../x", version: 2 })).status).toBe(400);
    expect((await ask({ projectId: "PRO-1", livrableId: "L-1", jeton: TOKEN, version: 2, url: "https://ailleurs.invalid" })).status).toBe(400);
    expect((await ask("x".repeat(3_000))).status).toBe(413);
    vi.stubEnv("BARRE_REVUE_TOKEN", "trop-court");
    expect(await (await ask()).json()).toMatchObject({ code: "CLIENT_REVIEW_CLOSED" });
    expect(native.calls).toEqual([]);
  });

  it.each([
    [{}, { projectId: "PRO-1", livrableId: "L-1", jeton: "a".repeat(24), version: 2 }, 404, "LINK_UNKNOWN"],
    [{}, { projectId: "PRO-1", livrableId: "L-2", jeton: TOKEN, version: 2 }, 409, "LINK_MISMATCH"],
    [{}, { projectId: "PRO-1", livrableId: "L-1", jeton: TOKEN, version: 1 }, 409, "LINK_MISMATCH"],
    [{ revoque_le: CREATED }, undefined, 410, "LINK_REVOKED"],
    [{ expire_le: iso(Date.now() - 1) }, undefined, 410, "LINK_EXPIRED"],
  ])("ne publie pas un lien %j inconnu, d’une autre pièce, révoqué ou expiré", async (link, body, status, code) => {
    data = base(link);
    const response = await ask(body);
    expect([response.status, (await response.json()).code]).toEqual([status, code]);
    expect(native.calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  it("dit à l’agence qu’une version sans visuel ne part pas, et qu’un envoi non reçu se reprend", async () => {
    data = base({}, { vignette: "data:image/jpeg;base64,AAAA", hd: undefined });
    const missing = await ask();
    expect([missing.status, (await missing.json()).code]).toEqual([409, "VISUAL_MISSING"]);
    data = base();
    native.down = true;
    const down = await ask();
    expect([down.status, (await down.json()).code]).toEqual([503, "PUBLICATION_FAILED"]);
  });

  it("déclare la capacité dans le contexte seulement quand le secret est posé de ce côté", async () => {
    const actor = { userId: "actor-a", role: "OPERATOR", operatorId: "agency-a" };
    expect((await getBarreBrandContext(actor)).clientReview).toBe("CLIENT_REVIEW_V1");
    vi.stubEnv("BARRE_REVUE_TOKEN", "x".repeat(31));
    expect((await getBarreBrandContext(actor)).clientReview).toBeUndefined();
    vi.stubEnv("BARRE_REVUE_TOKEN", "");
    expect("clientReview" in await getBarreBrandContext(actor)).toBe(false);
  });
});
