/**
 * Un original ou une base de plus de 16 Mo arrive entier au serveur natif de La
 * Barre (S5a ; 1 Mo = 1 048 576 octets, comme dans La Barre).
 *
 * Next copie le corps de toute requête que son proxy (`src/proxy.ts`) traite, et
 * coupe cette copie à `experimental.proxyClientMaxBodySize` (16 Mo) : la route
 * relayait alors un corps tronqué, que le serveur natif refusait (400, taille
 * différente de `X-La-Barre-Taille`), ou qu'elle lisait comme un JSON illisible
 * pour une base. Les écritures de La Barre ne passent donc plus par le proxy.
 * Ces tests suivent le chemin de production : le compilateur de matcher de Next
 * sur la vraie configuration, la copie du corps par Next, la route, puis un faux
 * serveur natif local qui compte et hache ce qu'il reçoit.
 *
 * Ils reposent sur trois éléments internes de Next (`getMiddlewareMatchers`,
 * `getCloneableBody`, l'avertissement « Request body exceeded 16MB ») : à revoir
 * à chaque montée de version de Next.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextConfig } from "next";
import * as staticInfo from "next/dist/build/analysis/get-page-static-info";
import type { ProxyMatcher } from "next/dist/build/analysis/get-page-static-info";
import { getCloneableBody } from "next/dist/server/body-streams";
import { getMiddlewareRouteMatcher } from "next/dist/shared/lib/router/utils/middleware-route-matcher";
import nextConfig from "../../../next.config";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), actor: vi.fn() }));
vi.mock("next-auth/jwt", () => ({ getToken: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: mocks.auth }));
vi.mock("@/server/services/operator-isolation", () => ({ getOperatorContext: mocks.actor }));
// A saved base is stamped with the person of the session, read back by name only.
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: async () => ({ id: "actor-a", name: null }) } } }));
import { config as proxyConfig } from "@/proxy";
import { PUT } from "@/app/la-barre/[[...path]]/route";

// The function Next's build applies to `config.matcher` (exported by Next, not declared in its types).
const { getMiddlewareMatchers } = staticInfo as unknown as {
  getMiddlewareMatchers: (matcher: unknown, config: NextConfig) => ProxyMatcher[];
};
const proxyMatches = getMiddlewareRouteMatcher(getMiddlewareMatchers(proxyConfig.matcher, nextConfig));
const runsProxy = (pathname: string) => proxyMatches(pathname, undefined as never, {});
const LIMIT = nextConfig.experimental?.proxyClientMaxBodySize as number;
const MIB = 1024 * 1024;
const ORIGIN = "https://workspace.example";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("which La Barre addresses Next's proxy still handles", () => {
  it.each([
    "/la-barre/assets/review/originaux/L-1-f-a.mov",
    "/la-barre/assets/review/livrables/L-1-f-a.jpg",
    "/la-barre/assets/review/preuves/L-1-f-a.pdf",
    "/la-barre/depots/beignet-paradise.json",
  ])("leaves %s to the La Barre route, whose body it would cut", (pathname) => {
    expect(runsProxy(pathname)).toBe(false);
  });

  it.each([
    "/", "/cockpit", "/cockpit/operate/requests", "/console", "/login",
    "/la-barre", "/la-barre/index.html", "/la-barre/app/image.js", "/la-barre/styles/base.css",
    "/la-barre/partage/0123456789abcdef01234567/document",
    "/la-barre/partage/0123456789abcdef01234567/media/assets/review/originaux/L-1-f-a.mov",
    "/la-barre/assets/production/master.mov", "/la-barre/assets/review", "/la-barre/assets/reviewer/a.jpg",
  ])("still canonicalises and protects %s", (pathname) => {
    expect(runsProxy(pathname)).toBe(true);
  });
});

describe("an original of 17 MiB through the relay", () => {
  let upstream: Server;
  let received: { length: number; sha256: string; announced?: string }[] = [];
  let warn: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    // La Barre's native guard (servir.mjs, adoption/21-fichiers): a body that is not the announced size is refused.
    upstream = createServer((request, response) => {
      // No saved base yet: the relay reads it before writing it (saveBarreBase).
      if (request.method === "GET") { response.writeHead(404).end(); return; }
      const hash = createHash("sha256"); let length = 0;
      request.on("data", (chunk: Buffer) => { hash.update(chunk); length += chunk.length; });
      request.on("end", () => {
        const announced = request.headers["x-la-barre-taille"] as string | undefined;
        received.push({ length, sha256: hash.digest("hex"), announced });
        const refused = announced !== undefined && Number(announced) !== length;
        response.writeHead(refused ? 400 : 200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(refused ? { ok: false, code: "TAILLE_DIFFERENTE" } : { ok: true, octets: length }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => new Promise<void>((resolve) => upstream.close(() => resolve())));

  beforeEach(() => {
    received = [];
    vi.stubEnv("PORTFOLIO_BARRE_OPERATOR_IDS", "agency-a");
    vi.stubEnv("PORTFOLIO_BARRE_UPSTREAM", `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
    vi.stubEnv("AUTH_URL", ""); vi.stubEnv("NEXTAUTH_URL", "");
    mocks.auth.mockResolvedValue({ user: { id: "actor-a" } });
    mocks.actor.mockResolvedValue({ userId: "actor-a", role: "OPERATOR", operatorId: "agency-a" });
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => { warn.mockRestore(); vi.unstubAllEnvs(); });

  /** The body the route handler reads, by Next's own steps: a copy for the proxy only when its matcher applies. */
  async function handlerBody(bytes: Buffer, throughProxy: boolean): Promise<Readable> {
    const chunks = function* () { for (let at = 0; at < bytes.length; at += 65536) yield bytes.subarray(at, at + 65536); };
    const incoming = Readable.from(chunks()) as IncomingMessage;
    if (!throughProxy) return incoming;
    const body = getCloneableBody(incoming, LIMIT);
    for await (const chunk of body.cloneBodyStream()) void chunk; // the proxy's copy, which it does not read
    await body.finalize();
    return incoming; // now the buffered copy Next hands to the route
  }
  async function send(rel: string, bytes: Buffer, throughProxy: boolean,
    headers: Record<string, string> = { "content-type": "video/quicktime", "x-la-barre-taille": String(bytes.length) }) {
    const stream = await handlerBody(bytes, throughProxy);
    const request = new Request(`${ORIGIN}/la-barre/${rel}`, {
      method: "PUT", body: Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, duplex: "half",
      headers: { origin: ORIGIN, ...headers },
    } as RequestInit);
    return PUT(request, { params: Promise.resolve({ path: rel.split("/") }) });
  }

  it("reaches La Barre whole, with the same SHA-256, because Next's proxy no longer copies it", async () => {
    const rel = "assets/review/originaux/L-1-f-a.mov", bytes = randomBytes(17 * MIB);
    expect(LIMIT).toBe(16 * MIB);
    const response = await send(rel, bytes, runsProxy(`/la-barre/${rel}`));
    expect(response.status).toBe(200);
    expect(received).toEqual([{ length: bytes.length, sha256: sha256(bytes), announced: String(bytes.length) }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reproduces the refusal the proxy caused: 16 MiB relayed, then 400 for a different size", async () => {
    const bytes = randomBytes(17 * MIB);
    const response = await send("assets/review/originaux/L-1-f-a.mov", bytes, true);
    expect(response.status).toBe(400);
    expect(received).toHaveLength(1);
    expect([received[0]!.length, received[0]!.announced]).toEqual([LIMIT, String(bytes.length)]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Request body exceeded 16MB"));
  });

  it("lets a saved base of 17 MiB reach La Barre whole, where the proxy's cut made it unreadable JSON (400)", async () => {
    vi.stubEnv("AUTH_SECRET", "a-test-secret-of-at-least-16-characters");
    const rel = "depots/beignet-paradise.json", headers = { "content-type": "application/json", "if-none-match": "*" };
    const bytes = Buffer.from(JSON.stringify({ schema: 5, note: "x".repeat(17 * MIB) }));
    const cut = await send(rel, bytes, true, headers);
    expect([cut.status, ((await cut.json()) as { quoi?: string }).quoi]).toEqual([400, "JSON illisible — rien n'a été écrit"]);
    expect(received).toEqual([]);
    const whole = await send(rel, bytes, runsProxy(`/la-barre/${rel}`), headers);
    expect(whole.status).toBe(200);
    expect(received).toEqual([{ length: bytes.length, sha256: sha256(bytes), announced: undefined }]);
  });
});
