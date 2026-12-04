import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ nodes: vi.fn(), pillars: vi.fn(), access: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { brandNode: { findMany: mocks.nodes }, pillar: { findMany: mocks.pillars } } }));
vi.mock("@/server/services/operator-isolation", () => ({ canAccessStrategy: mocks.access }));
import { getBarreBrandContext, resolveBarreBrands } from "@/server/services/brand-node/barre-context";
import { barreDocumentGrant } from "@/server/services/brand-node/barre-document";
import { cleanBarreDocument, compileBarreDocument, readBarreDocumentRuntime, sharedMediaPath } from "@/server/services/brand-node/barre-document-runtime";

const actor = { userId: "u", role: "OPERATOR", operatorId: "team" };
const node = { id: "node", name: "SPAWT", operatorId: "team", strategyId: "current", sourceRefs: [
  { system: "LA_BARRE", kind: "brand", id: "MQ" }, { system: "LA_FUSEE", kind: "strategy", id: "old-seed" },
] };
beforeEach(() => {
  vi.resetAllMocks(); mocks.nodes.mockResolvedValue([node]); mocks.access.mockResolvedValue(true);
  mocks.pillars.mockResolvedValue([{ id: "p", key: "a", currentVersion: 11, content: { prophecy: { vision: "Une ville vivante", horizon: "2029" } }, fieldCertainty: null, updatedAt: new Date("2026-10-16T00:00:00Z") }]);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("native readers use current authorized brand sources", () => {
  it("uses the attached current strategy, exact typed value/version and the native access check", async () => {
    const data = await getBarreBrandContext(actor);
    expect(mocks.access).toHaveBeenCalledWith("current", actor);
    expect(mocks.pillars.mock.calls[0]![0].where.strategyId).toBe("current");
    expect(data.brands.MQ?.fields["a.prophecy"]).toMatchObject({ value: { vision: "Une ville vivante", horizon: "2029" }, sourceId: "p", sourceVersion: 11, provenance: "UNKNOWN" });
    expect(mocks.nodes.mock.calls[0]![0].where.operatorId).toBe("team");
    expect(JSON.stringify(data)).not.toContain("old-seed");
  });
  it("neither a sourceRef nor a guessed document brand grants another strategy", async () => {
    mocks.access.mockResolvedValue(false);
    expect((await getBarreBrandContext(actor)).brands).toEqual({});
    expect(mocks.pillars).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue(true);
    expect((await getBarreBrandContext(actor, ["OTHER"])).brands).toEqual({});
  });
  it("proposes own authorized identities without loading their platform until selected", async () => {
    mocks.nodes.mockResolvedValue([{ ...node, sourceRefs: [] }]);
    const discovery = await getBarreBrandContext(actor);
    expect(discovery.choices).toEqual([{ id: "MQ-FUSEE-node", nodeId: "node", strategyId: "current", name: "SPAWT", url: "/cockpit/brand/fondation?strategy=current" }]);
    expect(discovery.brands).toEqual({}); expect(mocks.pillars).not.toHaveBeenCalled();
    const selected = await getBarreBrandContext(actor, ["MQ-FUSEE-node"]);
    expect(selected.brands["MQ-FUSEE-node"]?.nodeId).toBe("node");
    expect(mocks.pillars).toHaveBeenCalledTimes(1);
  });
  it("does not offer another operator’s brand to an administrator or resolve another Barre namespace", async () => {
    mocks.nodes.mockResolvedValue([{ ...node, operatorId: "elsewhere" }]);
    expect((await getBarreBrandContext({ ...actor, role: "ADMIN" })).choices).toEqual([]);
    mocks.pillars.mockClear();
    vi.stubEnv("PORTFOLIO_BARRE_INSTANCE", "barre-own");
    mocks.nodes.mockResolvedValue([node]);
    const data = await getBarreBrandContext(actor, ["MQ"]);
    expect(data.brands).toEqual({}); expect(mocks.pillars).not.toHaveBeenCalled();
  });
  it("declares the campaign review reception and resolves review brands without loading pillars", async () => {
    expect((await getBarreBrandContext(actor)).campaignReviewReception).toBe("CAMPAIGN_REVIEW_V1");
    mocks.pillars.mockClear();
    expect(await resolveBarreBrands(actor, ["MQ", "OTHER"])).toEqual({ brands: [{ id: "MQ", nodeId: "node", strategyId: "current", name: "SPAWT" }], ambiguous: [] });
    expect(mocks.pillars).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue(false);
    expect((await resolveBarreBrands(actor, ["MQ"])).brands).toEqual([]);
    mocks.access.mockResolvedValue(true);
    mocks.nodes.mockResolvedValue([node, { ...node, id: "other", operatorId: "another-company" }]);
    expect(await resolveBarreBrands({ ...actor, role: "ADMIN" }, ["MQ"])).toEqual({ brands: [], ambiguous: ["MQ"] });
  });
  it("refuses ambiguous company/strategy assignments instead of choosing the first", async () => {
    mocks.nodes.mockResolvedValue([node, { ...node, id: "other", operatorId: "another-company" }]);
    const data = await getBarreBrandContext({ ...actor, role: "ADMIN" });
    expect(data.brands).toEqual({}); expect(data.issues).toHaveLength(1); expect(mocks.pillars).not.toHaveBeenCalled();
  });
});

describe("one published document is not a corpus or private pillar grant", () => {
  const token = "b".repeat(24);
  const data = (share: object) => ({ projets: [{ id: "P", partages: { cadrage: share } }] });
  it("rejects old exposed tokens, malformed tokens and duplicate assignments; accepts only the renewed document", () => {
    expect(barreDocumentGrant(data({ jeton: token }), token)).toBeNull();
    expect(barreDocumentGrant(data({ jeton: token, portee: "document" }), "../secret")).toBeNull();
    expect(barreDocumentGrant(data({ jeton: token, portee: "document" }), token)?.doc).toBe("cadrage");
    const duplicate = data({ jeton: token, portee: "document" }); duplicate.projets.push({ ...duplicate.projets[0]!, id: "OTHER" });
    expect(barreDocumentGrant(duplicate, token)).toBeNull();
  });
  it("removes executable content and grants only media actually shown in the document", () => {
    const result = cleanBarreDocument('<div><h1>Le dossier</h1><script>fetch("/private")</script><iframe src="/private"></iframe><template><img src=x onerror=alert(1)></template><img src="assets/review/a.jpg" onerror="alert(1)"><a href="javascript:alert(1)">Pièce</a><img src="assets/production/master.png"><img src="https://tracker.invalid/pixel"><p>Le texte reste.</p></div>');
    expect(result.mediaPaths).toEqual(["assets/review/a.jpg"]);
    expect(result.html).not.toMatch(/<script|<iframe|<template|onerror|javascript:|tracker.invalid|assets\/production/);
    expect(result.html).toContain("Le texte reste.");
    expect(cleanBarreDocument(result.html)).toEqual(result);
  });
  it.each(["depots/beignet-paradise.json", "assets/production/master.jpg", "assets/../secret.pdf", "assets/%2e%2e/secret.pdf", "https://other.invalid/private.jpg"])("refuses non-document file %s", (path) => {
    expect(sharedMediaPath(path)).toBeNull();
  });
});

describe("the document compiler runs every script La Barre's page loads, in its order", () => {
  // Exact copy of La Barre's index.html (main 3599776f). Since 19 October it loads
  // app/ateliers/approches/raccord.js, whose APPROCHES_CONTEXT app/approches.js reads as it
  // loads: a compiler that skipped the subfolder stopped on a ReferenceError, for every document.
  const INDEX = readFileSync(join(__dirname, "../../fixtures/la-barre/index.html"), "utf8");
  // Stand-ins for the native scripts this test needs; every other script is empty.
  const NATIVE: Record<string, string> = {
    "app/ateliers/approches/raccord.js": "window.APPROCHES_CONTEXT = { schema: 'la-barre-approches-v1' };",
    "app/approches.js": "window.APPROCHES = { contrat: APPROCHES_CONTEXT.schema };",
    "app/depot.js": "window.DEPOT = { charger: function () { this.base = JSON.parse(localStorage.getItem('la-barre')); return true; }," +
      " trouve: function (c, id) { return this.base[c].find(function (x) { return x.id === id; }); } };",
    "app/vault.js": "window.VAULT = { connecter: function () {} };",
    "app/partage.js": "window.PARTAGE = { page: function (root) { root.innerHTML = '<h1>Présentation</h1><p>' + APPROCHES.contrat + '</p>'; } };",
  };
  function serveNative(index: string, hash: string) {
    const asked: string[] = [];
    vi.stubEnv("PORTFOLIO_BARRE_UPSTREAM", "http://private-barre:3000/");
    vi.stubGlobal("fetch", vi.fn(async (target: URL) => {
      const rel = decodeURIComponent(new URL(String(target)).pathname.slice(1));
      asked.push(rel);
      return new Response(rel === "index.html" ? index : NATIVE[rel] ?? "", { headers: { "x-la-barre-runtime": hash } });
    }));
    return asked;
  }
  const context = { generatedAt: "2026-12-04T00:00:00.000Z", sharingMode: "DOCUMENT_V2" as const, brands: {}, issues: [] };

  it("loads the approaches contract kept in a subfolder, just before the screen that reads it, and compiles", async () => {
    const asked = serveNative(INDEX, "a".repeat(64));
    const runtime = await readBarreDocumentRuntime();
    const scripts = asked.slice(1);
    const inPage = [...INDEX.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]!);
    expect(scripts).toEqual(inPage.filter((file) => file !== "app/application.js"));
    expect([scripts.length, runtime.scripts.length, inPage.length]).toEqual([114, 114, 115]);
    expect(scripts.indexOf("app/ateliers/approches/raccord.js")).toBe(scripts.indexOf("app/approches.js") - 1);
    const data = { projets: [{ id: "P", partages: { presentation: { jeton: "d".repeat(24), portee: "document" } } }] };
    const rendered = compileBarreDocument(runtime, data, "P", "presentation", context);
    expect(rendered.html).toBe("<h1>Présentation</h1><p>la-barre-approches-v1</p>");
  });

  it("still reads no script outside app/, and none whose path leaves it", async () => {
    const index = '<link rel="stylesheet" href="styles/base.css" />' + ["app/compilateur.js", "app/partage.js", "app/../depots/base.js",
      "app/.cache/x.js", "app/a/b/c/d/trop-profond.js", "assets/review/x.js", "https://cdn.invalid/x.js", "app/application.js"]
      .map((file) => `<script src="${file}"></script>`).join("") + '<script src="app/vue.js" defer></script>';
    const asked = serveNative(index, "b".repeat(64));
    await readBarreDocumentRuntime();
    expect(asked).toEqual(["index.html", "app/compilateur.js", "app/partage.js"]);
  });
});
