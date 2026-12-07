import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), actor: vi.fn(), fetch: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/auth/config", () => ({ auth: mocks.auth }));
vi.mock("@/server/services/operator-isolation", () => ({ getOperatorContext: mocks.actor }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: mocks.user } } }));
import { GET, POST } from "@/app/la-barre/[[...path]]/route";

const SECRET = "moteur-de-recette-".padEnd(48, "9");
const ORIGIN = "https://workspace.example";
const TASK = "0f1e2d3c-4b5a-4968-8776-655443322110";
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
const url = (rel: string) => ORIGIN + "/la-barre/" + rel;
const as = (role: string) => mocks.actor.mockResolvedValue({ userId: "actor-a", role, operatorId: "agency-a" });
const post = (rel: string, body: string, headers: Record<string, string> = { origin: ORIGIN }) =>
  POST(new Request(url(rel), { method: "POST", body, headers }), context(rel.split("/")));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PORTFOLIO_BARRE_OPERATOR_IDS", "agency-a");
  vi.stubEnv("PORTFOLIO_BARRE_UPSTREAM", "http://private-barre:3000");
  vi.stubEnv("AUTH_URL", ORIGIN); vi.stubEnv("NEXTAUTH_URL", "");
  vi.stubEnv("BARRE_MOTEUR_TOKEN", SECRET);
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.auth.mockResolvedValue({ user: { id: "actor-a" } });
  as("OPERATOR");
  mocks.fetch.mockImplementation(async () => Response.json({ ok: true, tache: TASK }, { status: 202 }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("La Barre's engine through the authenticated session", () => {
  it("refuses an anonymous visitor without reaching the engine", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await GET(new Request(url("ingestion/etat")), context(["ingestion", "etat"]))).status).toBe(401);
    expect((await post("ingestion/marque", "{}")).status).toBe(401);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("relays the engine state with the installation's Bearer, never the person's cookies", async () => {
    as("USER");
    mocks.fetch.mockResolvedValue(Response.json({ ok: true, moteur: "Codex" }));
    const response = await GET(new Request(url("ingestion/etat"), { headers: { cookie: "session=secret" } }), context(["ingestion", "etat"]));
    expect(response.status).toBe(200);
    const [target, init] = mocks.fetch.mock.calls[0]!;
    expect(String(target)).toBe("http://private-barre:3000/ingestion/etat");
    expect(init.headers.Authorization).toBe("Bearer " + SECRET);
    expect(JSON.stringify(init.headers)).not.toContain("session=secret");
  });

  it("says the engine is not linked when the installation has no secret", async () => {
    vi.stubEnv("BARRE_MOTEUR_TOKEN", "court");
    const state = await (await GET(new Request(url("ingestion/etat")), context(["ingestion", "etat"]))).json();
    expect(state.ok).toBe(false);
    expect((await post("ingestion/marque", "{}")).status).toBe(503);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("starts a reading for a write role from La Barre's own origin, and returns its task", async () => {
    const response = await post("ingestion/marque", '{"mode":"rediger"}');
    expect(response.status).toBe(202);
    expect((await response.json()).tache).toBe(TASK);
    const [target, init] = mocks.fetch.mock.calls[0]!;
    expect(String(target)).toBe("http://private-barre:3000/ingestion/marque");
    expect(init.headers["X-La-Barre"]).toBe("1");
  });

  it("refuses a reading from a read-only member or a foreign origin", async () => {
    as("USER");
    expect((await post("ingestion/marque", "{}")).status).toBe(403);
    as("OPERATOR");
    expect((await post("ingestion/marque", "{}", { origin: "https://other.example" })).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("refuses a body above 30 MB before reaching the engine", async () => {
    const response = await post("ingestion/marque", "{}", { origin: ORIGIN, "content-length": String(31 * 1024 * 1024) });
    expect(response.status).toBe(413);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reads a task by its id only", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ fin: false }));
    expect((await GET(new Request(url("ingestion/tache/" + TASK)), context(["ingestion", "tache", TASK]))).status).toBe(200);
    expect(String(mocks.fetch.mock.calls[0]![0])).toBe("http://private-barre:3000/ingestion/tache/" + TASK);
    mocks.fetch.mockClear();
    expect((await GET(new Request(url("ingestion/tache/x")), context(["ingestion", "tache", "x"]))).status).toBe(404);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("keeps signing the engine in to administrators", async () => {
    expect((await post("moteur/connexion", "")).status).toBe(403);
    expect((await GET(new Request(url("moteur/connexion")), context(["moteur", "connexion"]))).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
    as("ADMIN");
    mocks.fetch.mockResolvedValue(Response.json({ enCours: true, url: "https://auth.openai.com/codex/device", code: "ABCD-EFGH" }));
    const response = await post("moteur/connexion", "");
    expect(response.status).toBe(200);
    expect((await response.json()).code).toBe("ABCD-EFGH");
  });

  it("answers in its own words when La Barre does not respond", async () => {
    mocks.fetch.mockRejectedValue(new Error("down"));
    const response = await GET(new Request(url("ingestion/etat")), context(["ingestion", "etat"]));
    expect(response.status).toBe(503);
  });
});
