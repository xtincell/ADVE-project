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
import { GET, HEAD, POST, PUT } from "@/app/la-barre/[[...path]]/route";
import { getBarreBrandContext } from "@/server/services/brand-node/barre-context";
import {
  BARRE_REVIEW_LIMITS, BARRE_REVIEW_SHELL, barreReviewMediaPath, barreReviewPoints, barreReviewTitle, barreReviewVisual, barreRevueGrant,
  resetBarreReviewBudgets,
} from "@/server/services/brand-node/barre-revue";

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
  resetBarreReviewBudgets();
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
/** The client's page is served by the team's route, before any session: `/la-barre/revue/<jeton>/<rel>`. */
const open = (rel: string, init: RequestInit & { token?: string } = {}) => {
  const token = init.token ?? TOKEN;
  const request = new Request(`${ORIGIN}/la-barre/revue/${token}/${rel}`, init);
  const context = { params: Promise.resolve({ path: ["revue", token, ...(rel ? rel.split("/") : [])] }) };
  const handler = { HEAD, POST, PUT }[init.method as "HEAD" | "POST" | "PUT"] ?? GET;
  return handler(request, context);
};
const ANSWER = { reponseId: "33333333-3333-4333-8333-333333333333", decision: "modifs", nom: "  Client de recette ", texte: "Le logo plus grand",
  version: 2, points: [{ x: 10, y: 20, page: 1, instant: null, texte: "Ici" }, { x: null, y: null, page: 1, instant: 12.5, texte: "À cet instant" }] };
const reply = (body: unknown = ANSWER, headers: Record<string, string> = {}) =>
  open("reponse", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", origin: ORIGIN, "x-real-ip": "198.51.100.7", ...headers } });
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

describe("la page publique /la-barre/revue/<jeton>/", () => {
  it("sert la coquille exacte, sous une politique de contenu limitée à ce lien", async () => {
    await publish();
    mocks.auth.mockClear(); mocks.actor.mockClear();
    const bare = await open("");
    expect([bare.status, bare.headers.get("location")]).toEqual([307, `/la-barre/revue/${TOKEN}/piece`]);
    const page = await open("piece");
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(BARRE_REVIEW_SHELL);
    expect(BARRE_REVIEW_SHELL).toContain('<main id="revue-client"></main><script src="app/epingle.js"></script><script src="app/revue-client.js"></script>');
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect([page.headers.get("cache-control"), page.headers.get("referrer-policy"), page.headers.get("x-robots-tag"), page.headers.get("cross-origin-resource-policy")])
      .toEqual(["no-store", "no-referrer", "noindex, nofollow", "same-origin"]);
    const csp = Object.fromEntries(page.headers.get("content-security-policy")!.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
    const here = `${ORIGIN}/la-barre/revue/${TOKEN}/`;
    expect(csp).toEqual({
      "default-src": ["'none'"], "script-src": [`${here}app/epingle.js`, `${here}app/revue-client.js`], "style-src": [`${here}styles/revue-client.css`],
      "font-src": [`${here}styles/polices/`], "img-src": [`${here}media/`], "media-src": [`${here}media/`], "connect-src": [`${here}donnees.json`, `${here}reponse`],
      "object-src": ["'none'"], "frame-src": ["'none'"], "worker-src": ["'none'"], "manifest-src": ["'none'"], "base-uri": ["'none'"], "form-action": ["'none'"], "frame-ancestors": ["'none'"],
    });
    expect((await open("piece", { method: "HEAD" })).body).toBeNull();
    // No account here: the session is never read, and nothing else can be written through this address.
    expect([mocks.auth, mocks.actor].map((m) => m.mock.calls.length)).toEqual([0, 0]);
    expect((await open("piece", { method: "PUT", body: "{}" })).status).toBe(405);
  });

  it("sert la page publiée, avec l’échéance et les remarques que la base dit aujourd’hui", async () => {
    await publish();
    const lr = piece(data);
    (lr.annotations as Row[]).push({ id: "AN-5", x: 80, y: 10, texte: "Le prix en plus gros", source: "lien", version: 2, reponseId: "44444444-4444-4444-8444-444444444444", quand: EXPIRES });
    ((lr.versions as Row[])[1]!.reponsesClient as Row[]).push({ id: "RC-2", reponseId: "44444444-4444-4444-8444-444444444444", lienRevue: TOKEN, annotations: ["AN-5"] });
    (lr.liensRevue as Row[])[0]!.expire_le = iso(Date.now() + 10 * DAY);
    const response = await open("donnees.json");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ schema: 1, titre: "Key visual — Ghana · Orvelle", projet: "Lancement de recette", agence: "Agence de recette", version: 2,
      expire_le: iso(Date.parse((lr.liensRevue as Row[])[0]!.expire_le as string)), media: { type: "image", src: "assets/review/livrables/L-1-b-hd.jpg" },
      points: [{ texte: "Le fond plus clair", x: 12.3, y: 40, quand: CREATED }, { texte: "Le prix en plus gros", x: 80, y: 10, quand: EXPIRES }] });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sert les cinq fichiers de La Barre sous leur type, et aucun autre", async () => {
    await publish();
    const types: Record<string, string> = { "app/epingle.js": "text/javascript; charset=utf-8", "app/revue-client.js": "text/javascript; charset=utf-8",
      "styles/revue-client.css": "text/css; charset=utf-8", "styles/polices/asap-normal-latin.woff2": "font/woff2", "styles/polices/asap-normal-latin-ext.woff2": "font/woff2" };
    for (const [rel, type] of Object.entries(types)) {
      const response = await open(rel);
      expect([rel, response.status, response.headers.get("content-type"), response.headers.get("x-content-type-options")]).toEqual([rel, 200, type, "nosniff"]);
      expect(await response.text()).toBe(`/* ${rel} */`);
    }
    native.calls = [];
    for (const rel of ["index.html", "app/o.js", "app/depot.js", "app/lien-revue.js", "app/application.js", "styles/planche.css",
      "styles/polices/sourceserif-normal-latin.woff2", "depots/beignet-paradise.json", "depots/manifeste.json", `assets/review/revue/${TOKEN}.json`,
      "assets/review/livrables/L-1-b-hd.jpg", "app/.cache", "corpus/a.md"]) {
      expect([rel, (await open(rel)).status]).toEqual([rel, 404]);
    }
    expect(native.calls.filter((c) => !c.path.startsWith("assets/review/revue/"))).toEqual([]);
  });

  it("relaie les seuls médias de la page publiée, par plages", async () => {
    await publish();
    const full = await open("media/assets/review/livrables/L-1-b-hd.jpg");
    expect([full.status, full.headers.get("content-type"), full.headers.get("x-interne"), await full.text()]).toEqual([200, "image/jpeg", null, "JPEG-COMPLET"]);
    expect(full.headers.get("content-security-policy")).toMatch(/^default-src 'none'; .*object-src 'none'.*frame-ancestors 'none'$/);
    const part = await open("media/assets/review/livrables/L-1-b-hd.jpg", { headers: { range: "bytes=0-3" } });
    expect([part.status, part.headers.get("content-range")]).toEqual([206, "bytes 0-3/40"]);
    expect(native.calls.at(-1)!.headers.get("range")).toBe("bytes=0-3");
    expect(native.calls.at(-1)!.headers.get("cookie")).toBeNull();
    native.calls = [];
    for (const rel of ["media/assets/review/livrables/L-1-a.jpg", "media/assets/review/livrables/L-1-b.jpg", "media/depots/beignet-paradise.json", "media"])
      expect([rel, (await open(rel)).status]).toEqual([rel, 404]);
    expect(native.calls.filter((c) => c.path.startsWith("assets/review/livrables/"))).toEqual([]);
  });

  it("dit au client, en clair, qu’un lien retiré ou expiré n’est plus valable, partout", async () => {
    await publish();
    piece(data).liensRevue = [{ ...(piece(data).liensRevue as Row[])[0]!, revoque_le: CREATED }];
    const page = await open("piece");
    expect(page.status).toBe(410);
    const html = await page.text();
    expect(html).toContain("Ce lien n’est plus valable");
    expect(html).toContain("L’agence l’a retiré.");
    expect(html).not.toMatch(/<script|Client de recette|L-1|PRO-1/);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const json = await open("donnees.json");
    expect([json.status, (await json.json()).code]).toEqual([410, "LIEN_REVOQUE"]);
    for (const rel of ["", "app/revue-client.js", "styles/polices/asap-normal-latin.woff2", "media/assets/review/livrables/L-1-b-hd.jpg"])
      expect([rel, (await open(rel)).status]).toEqual([rel, 410]);
    data = base({ expire_le: iso(Date.UTC(2026, 10, 30, 12)), cree_le: iso(Date.UTC(2026, 10, 1, 12)) });
    const expired = await open("piece");
    expect(expired.status).toBe(410);
    expect(await expired.text()).toContain("Il a expiré le 30 novembre 2026.");
  });

  it("ne mène nulle part avec un jeton inconnu, mal formé, une page jamais publiée ou une installation fermée", async () => {
    expect((await open("piece", { token: "a".repeat(24) })).status).toBe(404);
    const unpublished = await open("piece");
    expect(unpublished.status).toBe(404);
    expect(await unpublished.text()).toContain("pas encore mise en ligne");
    await publish();
    mocks.snapshot.mockClear();
    expect((await open("piece", { token: "../../depots" })).status).toBe(404);
    expect((await open("app/%2e%2e/index.html")).status).toBe(404);
    expect(mocks.snapshot).not.toHaveBeenCalled();
    // A page of another version than the link's is not this link's page.
    data = base({ version: 1 });
    expect((await open("piece")).status).toBe(404);
    data = base();
    vi.stubEnv("BARRE_REVUE_TOKEN", "");
    expect((await open("piece")).status).toBe(404);
  });

  it("dit d’attendre quand La Barre ne répond pas, sans détail interne", async () => {
    await publish();
    mocks.snapshot.mockRejectedValueOnce(new Error("La Barre répond 500 : /srv/la-barre/depots"));
    const page = await open("piece");
    expect(page.status).toBe(503);
    expect(await page.text()).not.toContain("/srv");
  });
});

describe("POST /la-barre/revue/<jeton>/reponse : la réponse du client", () => {
  it("relaie la réponse au serveur natif en Bearer, avec le jeton de l’adresse, et ne rend que ce que la page lit", async () => {
    let received: Row = {};
    native.answer = (body) => { received = body; return { status: 200, body: { ok: true, recu_le: "2026-12-04T10:00:00.000Z", versionDepassee: true, attentesCloses: 1, revision: '"base-2"' } }; };
    const response = await reply({ ...ANSWER, jeton: "b".repeat(24) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, recu_le: "2026-12-04T10:00:00.000Z", versionDepassee: true });
    const call = native.calls.find((c) => c.path === "revue-client/reponse")!;
    expect([call.method, call.headers.get("authorization"), call.headers.get("content-type"), call.headers.get("cookie")])
      .toEqual(["POST", `Bearer ${SECRET}`, "application/json", null]);
    expect(received).toEqual({ ...ANSWER, nom: "Client de recette", jeton: TOKEN });
  });

  it("rend tel quel un envoi déjà reçu, pour qu’un client qui réessaie ne réponde pas deux fois", async () => {
    native.answer = () => ({ status: 200, body: { ok: true, dejaRecu: true, recu_le: CREATED, versionDepassee: false } });
    expect(await (await reply()).json()).toEqual({ ok: true, dejaRecu: true, recu_le: CREATED, versionDepassee: false });
  });

  it.each([
    ["un nom vide", { nom: "   " }], ["un nom trop long", { nom: "N".repeat(81) }], ["une décision inconnue", { decision: "approuve" }],
    ["une demande sans rien à modifier", { texte: "", points: [] }], ["31 remarques", { points: Array.from({ length: 31 }, () => ({ x: 1, y: 1, texte: "a" })) }],
    ["un point hors de l’image", { points: [{ x: 101, y: 1, texte: "a" }] }], ["un point sans place ni instant", { points: [{ page: 2, texte: "a" }] }],
    ["un point vide", { points: [{ x: 1, y: 1, texte: "  " }] }], ["un identifiant illisible", { reponseId: "<script>" }], ["un message trop long", { texte: "m".repeat(2_001) }],
  ])("refuse sans rien relayer %s", async (_, change) => {
    const response = await reply({ ...ANSWER, ...change });
    expect([response.status, (await response.json()).code]).toEqual([400, "REPONSE_ILLISIBLE"]);
    expect(native.calls.find((c) => c.path === "revue-client/reponse")).toBeUndefined();
  });

  it("accepte « Je valide » sans message, et une remarque à un instant d’un film", async () => {
    expect((await reply({ reponseId: ANSWER.reponseId, decision: "valide", nom: "Client de recette", texte: "", version: 2, points: [] })).status).toBe(200);
    expect((await reply({ ...ANSWER, texte: "", points: [{ x: null, y: null, page: 1, instant: 3, texte: "Trop tôt" }] })).status).toBe(200);
  });

  it("refuse un corps trop lourd, d’un autre format, d’une autre origine, ou une autre méthode", async () => {
    expect((await reply("x".repeat(64 * 1024 + 1))).status).toBe(413);
    expect((await reply(JSON.stringify(ANSWER), { "content-type": "text/plain" })).status).toBe(415);
    expect((await reply(ANSWER, { origin: "https://ailleurs.invalid" })).status).toBe(403);
    const get = await open("reponse");
    expect([get.status, get.headers.get("allow")]).toEqual([405, "POST"]);
    expect((await open("piece", { method: "POST", body: "{}" })).status).toBe(405);
    expect(native.calls).toEqual([]);
  });

  it("répond 404 ou 410 sans écrire pour un lien inconnu, retiré ou expiré", async () => {
    data = base({ revoque_le: CREATED });
    expect([(await reply()).status]).toEqual([410]);
    data = base({ expire_le: iso(Date.now() - 1) });
    expect(await (await reply()).json()).toMatchObject({ code: "LIEN_EXPIRE" });
    data = base({ jeton: "a".repeat(24) });
    expect((await reply()).status).toBe(404);
    expect(native.calls.find((c) => c.path === "revue-client/reponse")).toBeUndefined();
  });

  it("garde le statut du serveur natif, jamais son texte, et ferme quand le secret manque ou que les deux serveurs ne s’accordent pas", async () => {
    native.answer = () => ({ status: 409, body: { ok: false, code: "ID_EN_CONFLIT", quoi: "La base n'a pas été remplacée : identifiant en double (AN-1, FB-1)." } });
    const conflict = await reply();
    const body = await conflict.json();
    expect([conflict.status, body.code]).toEqual([409, "ID_EN_CONFLIT"]);
    expect(JSON.stringify(body)).not.toMatch(/AN-1|FB-1|base/);
    native.answer = () => ({ status: 410, body: { ok: false, code: "LIEN_REVOQUE", quoi: "Ce lien de revue a été révoqué par l'agence." } });
    expect((await reply()).status).toBe(410);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    native.answer = () => ({ status: 401, body: { ok: false, code: "JETON_REFUSE" } });
    expect(await (await reply()).json()).toMatchObject({ ok: false, code: "RELAIS_INDISPONIBLE" });
    expect(String(warn.mock.calls[0]![0])).not.toContain(SECRET);
    native.down = true;
    expect((await reply()).status).toBe(503);
    native.down = false;
    vi.stubEnv("BARRE_REVUE_TOKEN", "");
    expect(await (await reply()).json()).toMatchObject({ code: "ROUTE_FERMEE" });
  });

  it("limite les envois d’une même adresse et d’un même lien, et dit quand réessayer", async () => {
    for (let i = 0; i < BARRE_REVIEW_LIMITS.answerFromAddress.limit; i++) expect((await reply()).status).toBe(200);
    const busy = await reply();
    expect([busy.status, (await busy.json()).code, Number(busy.headers.get("retry-after")) > 0]).toEqual([429, "TROP_D_ENVOIS", true]);
    expect((await reply(ANSWER, { "x-real-ip": "198.51.100.8" })).status).toBe(200);
    resetBarreReviewBudgets();
    for (let i = 0; i < BARRE_REVIEW_LIMITS.answerThroughLink.limit; i++) expect((await reply(ANSWER, { "x-real-ip": `203.0.113.${i}` })).status).toBe(200);
    expect((await reply(ANSWER, { "x-real-ip": "192.0.2.1" })).status).toBe(429);
  });

  it("limite aussi les lectures d’une même adresse", async () => {
    await publish();
    const from = { headers: { "x-real-ip": "198.51.100.9" } };
    for (let i = 0; i < BARRE_REVIEW_LIMITS.request.limit; i++) await open("styles/revue-client.css", from);
    const busy = await open("piece", from);
    expect([busy.status, Number(busy.headers.get("retry-after")) > 0]).toEqual([429, true]);
    expect(await busy.text()).toContain("Trop de demandes d’un coup");
  });
});
