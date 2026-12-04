/**
 * Les fichiers réels de La Barre à travers le relais (S5a de l’audit d’adoption).
 *
 * Le serveur natif reçoit désormais les GIF et les films QuickTime, des originaux
 * jusqu’à 200 Mo, en flux, avec la taille annoncée par le poste. Le relais doit
 * suivre (contrainte C-6 du plan) : mêmes formats, la taille transmise, et un
 * délai long pour `assets/review/originaux/` et `assets/review/preuves/` seulement :
 * une heure pour l’équipe, dix minutes pour un lien partagé, qui ne fait que lire.
 * Une base (`depots/*.json`) se lit d’un bloc par `fetch`, qui ne reprend pas un
 * corps coupé : dix minutes par la route de l’équipe.
 */
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), actor: vi.fn(), fetch: vi.fn(), published: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: mocks.auth }));
vi.mock("@/server/services/operator-isolation", () => ({ getOperatorContext: mocks.actor }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/server/services/brand-node/barre-document", async (original) => ({
  ...(await original<typeof import("@/server/services/brand-node/barre-document")>()),
  readPublishedBarreDocument: mocks.published,
}));
import { GET, PUT } from "@/app/la-barre/[[...path]]/route";
import { GET as GET_SHARED } from "@/app/la-barre/partage/[token]/[[...path]]/route";
import { BARRE_BASE_TIMEOUT_MS, BARRE_ORIGINAL_TIMEOUT_MS, BARRE_RELAY_TIMEOUT_MS, BARRE_SHARED_ORIGINAL_TIMEOUT_MS, barreRelayBody, barreRelayTimeout } from "@/server/services/brand-node/barre-connection";
import { cleanBarreDocument, sharedMediaPath } from "@/server/services/brand-node/barre-document-runtime";

const ORIGIN = "https://workspace.example";
const context = (rel: string) => ({ params: Promise.resolve({ path: rel.split("/") }) });
const put = (rel: string, headers: Record<string, string> = {}, body: BodyInit = new Uint8Array(4096)) =>
  PUT(new Request(`${ORIGIN}/la-barre/${rel}`, { method: "PUT", body, headers: { origin: ORIGIN, ...headers } }), context(rel));
let delays: number[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PORTFOLIO_BARRE_OPERATOR_IDS", "agency-a");
  vi.stubEnv("PORTFOLIO_BARRE_UPSTREAM", "http://private-barre:3000");
  vi.stubEnv("AUTH_URL", ""); vi.stubEnv("NEXTAUTH_URL", "");
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.auth.mockResolvedValue({ user: { id: "actor-a" } });
  mocks.actor.mockResolvedValue({ userId: "actor-a", role: "OPERATOR", operatorId: "agency-a" });
  mocks.fetch.mockImplementation(async () => new Response('{"ok":true}', { headers: { "Content-Type": "application/json" } }));
  delays = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => { delays.push(ms); return timeout(ms); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("La Barre originals through the relay", () => {
  it.each([["gif", "image/gif"], ["mov", "video/quicktime"], ["m4v", "video/x-m4v"], ["mp4", "video/mp4"], ["pdf", "application/pdf"]])(
    "forwards a .%s original as is, with the size the workstation announced", async (ext, type) => {
      const rel = `assets/review/originaux/L-1-f-a.${ext}`;
      const response = await put(rel, { "content-type": type, "x-la-barre-taille": "4096", cookie: "authjs.session-token=secret" });
      expect(response.status).toBe(200);
      expect(mocks.fetch).toHaveBeenCalledTimes(1);
      const [target, options] = mocks.fetch.mock.calls[0] as [URL, RequestInit];
      expect(String(target)).toBe(`http://private-barre:3000/${rel}`);
      expect(options.method).toBe("PUT");
      const headers = options.headers as Headers;
      expect([headers.get("content-type"), headers.get("x-la-barre-taille"), headers.get("cookie")]).toEqual([type, "4096", null]);
    });

  it("accepts a GIF beside the thumbnails too, as La Barre's native server does", async () => {
    expect((await put("assets/review/livrables/L-1-f-a.gif", { "content-type": "image/gif" })).status).toBe(200);
  });

  it.each(["assets/review/originaux/page.html", "assets/review/originaux/logo.svg", "assets/review/originaux/outil.exe",
    "assets/review/originaux/sans-extension", "assets/production/master.mov"])("still refuses to write %s", async (rel) => {
    const response = await put(rel, { "content-type": "application/octet-stream" });
    expect([403, 404]).toContain(response.status);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("still keeps writing to the team: a reader cannot send an original", async () => {
    mocks.actor.mockResolvedValue({ userId: "actor-a", role: "USER", operatorId: "agency-a" });
    expect((await put("assets/review/originaux/L-1-f-a.mov", { "content-type": "video/quicktime" })).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("gives an original or a proof an hour, to be sent and to be read, and keeps a minute for everything else", async () => {
    await put("assets/review/originaux/L-1-f-a.mov", { "content-type": "video/quicktime" });
    await GET(new Request(`${ORIGIN}/la-barre/assets/review/originaux/L-1-f-a.mov`, { headers: { range: "bytes=0-" } }),
      context("assets/review/originaux/L-1-f-a.mov"));
    await put("assets/review/livrables/L-1-f-a.jpg", { "content-type": "image/jpeg" });
    await GET(new Request(`${ORIGIN}/la-barre/index.html`), context("index.html"));
    await put("assets/review/preuves/preuve-a.pdf", { "content-type": "application/pdf" });
    expect(delays).toEqual([BARRE_ORIGINAL_TIMEOUT_MS, BARRE_ORIGINAL_TIMEOUT_MS, BARRE_RELAY_TIMEOUT_MS, BARRE_RELAY_TIMEOUT_MS, BARRE_ORIGINAL_TIMEOUT_MS]);
    expect((mocks.fetch.mock.calls[1]![1] as RequestInit & { headers: Headers }).headers.get("range")).toBe("bytes=0-");
    expect([BARRE_ORIGINAL_TIMEOUT_MS, BARRE_RELAY_TIMEOUT_MS]).toEqual([3_600_000, 60_000]);
  });

  it("keeps the long delay to the originals and proofs folders themselves", () => {
    // A proof (the PDF of a delivery note, a signed BAT) is accepted up to 24 MB by La Barre: a minute would cut it too.
    for (const rel of ["assets/review/originaux/L-1-f-a.mov", "assets/review/preuves/preuve-a.pdf"]) {
      expect(barreRelayTimeout(rel)).toBe(BARRE_ORIGINAL_TIMEOUT_MS);
      expect(barreRelayTimeout(rel, "shared")).toBe(BARRE_SHARED_ORIGINAL_TIMEOUT_MS);
    }
    for (const rel of ["assets/review/originaux/sous/a.mov", "assets/review/originaux-faux/a.mov", "assets/review/preuves/sous/a.pdf",
      "assets/review/preuves-faux/a.pdf", "assets/review/livrables/L-1-f-a.jpg", "assets/review/a.mov", "depots/sous/base.json", "depots/base.json.bak"]) {
      expect(barreRelayTimeout(rel)).toBe(BARRE_RELAY_TIMEOUT_MS);
      expect(barreRelayTimeout(rel, "shared")).toBe(BARRE_RELAY_TIMEOUT_MS);
    }
  });

  it("gives the team ten minutes to read or save a base, which fetch does not resume once cut", async () => {
    // A base of 24 MB read at 1 Mbit/s takes more than three minutes: a minute cut it, and the workstation does not resume it.
    expect([barreRelayTimeout("depots/base.json"), barreRelayTimeout("depots/base.json", "shared"), BARRE_BASE_TIMEOUT_MS])
      .toEqual([BARRE_BASE_TIMEOUT_MS, BARRE_RELAY_TIMEOUT_MS, 600_000]);
    await GET(new Request(`${ORIGIN}/la-barre/depots/base.json`), context("depots/base.json"));
    await put("depots/base.json", { "content-type": "application/json" }, "{}");
    expect(delays).toEqual([BARRE_BASE_TIMEOUT_MS, BARRE_BASE_TIMEOUT_MS]);
  });
});

describe("La Barre originals in a shared document", () => {
  const token = "0123456789abcdef01234567";
  it("shows a QuickTime film of a published document, read for up to ten minutes without a session", async () => {
    const { html, mediaPaths } = cleanBarreDocument('<video src="assets/review/originaux/L-1-f-a.mov"></video><video src="assets/review/originaux/L-1-f-b.m4v"></video>');
    expect(mediaPaths).toEqual(["assets/review/originaux/L-1-f-a.mov", "assets/review/originaux/L-1-f-b.m4v"]);
    expect(html).toContain('src="media/assets/review/originaux/L-1-f-a.mov"');
    expect(sharedMediaPath("assets/review/originaux/outil.exe")).toBeNull();
    mocks.published.mockResolvedValue({ stylePaths: [], mediaPaths, html, publishedAt: new Date().toISOString() });
    const path = ["media", "assets", "review", "originaux", "L-1-f-a.mov"];
    const response = await GET_SHARED(new Request(`${ORIGIN}/la-barre/partage/${token}/${path.join("/")}`, { headers: { range: "bytes=0-1023" } }),
      { params: Promise.resolve({ token, path }) });
    expect(response.status).toBe(200);
    expect(String(mocks.fetch.mock.calls[0]![0])).toBe("http://private-barre:3000/assets/review/originaux/L-1-f-a.mov");
    expect(delays).toEqual([BARRE_SHARED_ORIGINAL_TIMEOUT_MS]);
    expect([BARRE_SHARED_ORIGINAL_TIMEOUT_MS < BARRE_ORIGINAL_TIMEOUT_MS, BARRE_SHARED_ORIGINAL_TIMEOUT_MS]).toEqual([true, 600_000]);
  });

  const UNREADABLE = "Ce film ne se lit pas dans ce navigateur. Demandez à l’agence une version en .mp4, ou réessayez depuis ce même lien.";
  const INTERRUPTED = "La lecture du film a été interrompue. Réessayez depuis ce même lien.";
  async function sharedPage(html: string) {
    mocks.published.mockResolvedValue({ stylePaths: [], mediaPaths: [], publishedAt: new Date().toISOString(), html });
    const response = await GET_SHARED(new Request(`${ORIGIN}/la-barre/partage/${token}/document`), { params: Promise.resolve({ token, path: ["document"] }) });
    return { response, page: await response.text() };
  }
  // JSDOM loads no media: the state a browser would have reached before the script ran is set by hand.
  type Failed = { error?: { code: number }; networkState?: number };
  const open = (page: string, failed: (video: HTMLVideoElement) => Failed = () => ({})) => new JSDOM(page, {
    runScripts: "dangerously",
    beforeParse(window) {
      for (const key of ["error", "networkState"] as const) {
        Object.defineProperty(window.HTMLMediaElement.prototype, key, {
          configurable: true, get(this: HTMLVideoElement) { return failed(this)[key] ?? (key === "error" ? null : 1); },
        });
      }
    },
  });
  const said = (document: Document) => [...document.querySelectorAll(".pt-film-illisible")]
    .map((p) => [p.previousElementSibling?.getAttribute("data-film"), p.textContent, p.getAttribute("role")]);

  it("says, under a film the browser cannot play, what to ask the agency for", async () => {
    // A ProRes .mov plays in Safari only: elsewhere the player stays dead, without a word.
    const { response, page } = await sharedPage('<video data-film="a" src="media/assets/review/originaux/L-1-f-a.mov"></video><p>Suite</p>' +
      '<video data-film="b"><source src="media/assets/review/originaux/L-1-f-b.mov"><source src="media/assets/review/originaux/L-1-f-b.m4v"></video>');
    const nonce = /script-src 'nonce-([^']+)'/.exec(response.headers.get("content-security-policy") ?? "")?.[1];
    expect(page.match(/<script\b[^>]*>/g)).toEqual([`<script nonce="${nonce}">`]);
    const dom = open(page);
    try {
      const { document, Event } = dom.window;
      const [film, other] = [...document.querySelectorAll("video")];
      const [first, last] = [...other!.querySelectorAll("source")];
      Object.defineProperty(film, "error", { value: { code: 4 } });
      film!.dispatchEvent(new Event("error"));
      film!.dispatchEvent(new Event("error"));
      first!.dispatchEvent(new Event("error"));
      expect(other!.nextElementSibling).toBeNull();
      last!.dispatchEvent(new Event("error"));
      expect(said(document)).toEqual([["a", UNREADABLE, "status"], ["b", UNREADABLE, "status"]]);
    } finally { dom.window.close(); }
  });

  it("tells a cut reading from a format the browser refuses", async () => {
    // The link's ten minutes or an unsteady connection end in MEDIA_ERR_NETWORK (2) or MEDIA_ERR_DECODE (3), not in a format.
    const { page } = await sharedPage('<video data-film="reseau" src="media/a.mov"></video><video data-film="decodage" src="media/b.mov"></video><video data-film="format" src="media/c.mov"></video>');
    const dom = open(page);
    try {
      const { document, Event } = dom.window;
      [2, 3, 4].forEach((code, i) => {
        const video = document.querySelectorAll("video")[i]!;
        Object.defineProperty(video, "error", { value: { code } });
        video.dispatchEvent(new Event("error"));
      });
      expect(said(document)).toEqual([["reseau", INTERRUPTED, "status"], ["decodage", INTERRUPTED, "status"], ["format", UNREADABLE, "status"]]);
    } finally { dom.window.close(); }
  });

  it("catches up a film that failed before the script ran, every source included", async () => {
    // Once every <source> has failed, `error` stays null: only NETWORK_NO_SOURCE (3) tells it.
    const { page } = await sharedPage('<video data-film="sources"><source src="media/a.mov"><source src="media/a.m4v"></video>' +
      '<video data-film="coupe" src="media/b.mov"></video><video data-film="format" src="media/c.mov"></video>' +
      '<video data-film="lu" src="media/d.mp4"></video><video data-film="vide"></video>');
    const dom = open(page, (video) => ({
      sources: { networkState: 3 }, coupe: { error: { code: 2 }, networkState: 3 }, format: { error: { code: 4 }, networkState: 3 },
      vide: { networkState: 3 },
    } as Record<string, Failed>)[video.getAttribute("data-film")!] ?? {});
    try {
      expect(said(dom.window.document)).toEqual([["sources", UNREADABLE, "status"], ["coupe", INTERRUPTED, "status"], ["format", UNREADABLE, "status"]]);
    } finally { dom.window.close(); }
  });

  it("keeps the sentence off paper, as La Barre's print style keeps the film off", async () => {
    const { response, page } = await sharedPage('<video data-film="a" src="media/a.mov"></video>');
    expect(page).toContain("<style>@media print{.pt-film-illisible{display:none}}</style></head>");
    expect(response.headers.get("content-security-policy")).toContain("style-src 'self' 'unsafe-inline'");
  });
});

describe("the relay's deadline, carried by the body itself", () => {
  // Node's fetch can lose the link between its signal and a body still streaming once the route
  // has returned (garbage collection of its internal Request). A film that ignores every signal
  // must therefore end at its deadline through the body the route hands back.
  const film = () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1024)); }, cancel: cancelled });
    return { body, cancelled };
  };
  async function readUntilDeadline(response: Response, delay: number) {
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toHaveLength(1024);
    let settled = false;
    const outcome = reader.read().then(() => "more bytes", (error: DOMException) => error.name).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    return outcome;
  }

  it("ends a film still streaming to the team after an hour, and stops reading La Barre", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { body, cancelled } = film();
    mocks.fetch.mockResolvedValue(new Response(body, { headers: { "content-type": "video/quicktime" } }));
    const rel = "assets/review/originaux/L-1-f-a.mov";
    const response = await GET(new Request(`${ORIGIN}/la-barre/${rel}`, { headers: { range: "bytes=0-" } }), context(rel));
    expect(await readUntilDeadline(response, BARRE_ORIGINAL_TIMEOUT_MS)).toBe("TimeoutError");
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("ends a film still streaming through a shared link after ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { body, cancelled } = film();
    mocks.fetch.mockResolvedValue(new Response(body, { headers: { "content-type": "video/quicktime" } }));
    const token = "0123456789abcdef01234567", path = ["media", "assets", "review", "originaux", "L-1-f-a.mov"];
    mocks.published.mockResolvedValue({ stylePaths: [], mediaPaths: [path.slice(1).join("/")], html: "", publishedAt: new Date().toISOString() });
    const response = await GET_SHARED(new Request(`${ORIGIN}/la-barre/partage/${token}/${path.join("/")}`), { params: Promise.resolve({ token, path }) });
    expect(await readUntilDeadline(response, BARRE_SHARED_ORIGINAL_TIMEOUT_MS)).toBe("TimeoutError");
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("passes a body through whole and leaves no timer once it has ended or been cancelled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const whole = barreRelayBody(new Response("La Barre").body, Date.now() + BARRE_RELAY_TIMEOUT_MS);
    expect(vi.getTimerCount()).toBe(1);
    expect(await new Response(whole).text()).toBe("La Barre");
    expect(vi.getTimerCount()).toBe(0);
    const { body, cancelled } = film();
    const left = barreRelayBody(body, Date.now() + BARRE_ORIGINAL_TIMEOUT_MS)!;
    await left.cancel("closed");
    expect([cancelled.mock.calls[0]?.[0], vi.getTimerCount()]).toEqual(["closed", 0]);
    expect(barreRelayBody(null, Date.now())).toBeNull();
  });
});
