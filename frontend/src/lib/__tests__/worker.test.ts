import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../../worker.js";

const base = "https://example.invalid/api/preprod/api/v0";
const env = {
  ASSETS: { fetch: async () => new Response("asset") },
  DEMETER_API_KEY: "provider-test",
};

afterEach(() => vi.unstubAllGlobals());

describe("Hosted Preprod provider", () => {
  it("routes only supported public Koios requests without forwarding credentials", async () => {
    const prefix = "https://example.invalid/api/koios/";
    const upstream = vi.fn(async (_url: string, _options: RequestInit) => new Response("[]"));
    vi.stubGlobal("fetch", upstream);
    const path = "address_txs?order=block_height.desc&limit=8";
    const request = new Request(prefix + path, {
      method: "POST",
      headers: { authorization: "Bearer undefined", cookie: "test", "content-type": "application/json" },
      body: JSON.stringify({ _addresses: ["vault"] }),
    });
    const response = await worker.fetch(request, { ASSETS: env.ASSETS });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual([]);
    const [url, options] = upstream.mock.calls[0];
    expect(url).toBe("https://preprod.koios.rest/api/v1/" + path);
    expect(new Headers(options.headers).get("authorization")).toBeNull();
    expect(new Headers(options.headers).get("cookie")).toBeNull();
    expect(await new Response(options.body).json()).toEqual({ _addresses: ["vault"] });
    for (const path of ["submittx", "other", "tip/extra"]) {
      expect((await worker.fetch(new Request(prefix + path), env)).status).toBe(405);
    }
    expect(upstream).toHaveBeenCalledTimes(1);
    await worker.fetch(new Request(prefix + "tip"), env);
    expect(upstream.mock.calls.at(-1)?.[0]).toBe("https://preprod.koios.rest/api/v1/tip");
  });

  it("keeps unrelated paths and missing secrets away from the upstream", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    expect(await (await worker.fetch(new Request(base + "2"), env)).text()).toBe("asset");
    expect((await worker.fetch(new Request(base), { ASSETS: env.ASSETS })).status).toBe(503);
    expect((await worker.fetch(new Request(base + "/blocks", { method: "POST" }), env)).status).toBe(405);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("only caches successful parameters and strips caller credentials", async () => {
    const upstream = vi.fn(async (_url: string, _options: RequestInit) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const request = new Request(base + "/epochs/latest/parameters", { headers: { authorization: "test", cookie: "test" } });
    const result = await worker.fetch(request, env);
    expect(result.headers.get("cache-control")).toBe("public, max-age=60");
    const [url, options] = upstream.mock.calls[0];
    expect(url).toBe("https://provider-test.cardano-preprod.blockfrost-m1.demeter.run/api/v0/epochs/latest/parameters");
    expect(new Headers(options.headers).has("authorization")).toBe(false);
    expect(new Headers(options.headers).has("cookie")).toBe(false);
    upstream.mockResolvedValueOnce(new Response("", { status: 429 }));
    expect((await worker.fetch(request, env)).headers.get("cache-control")).toBe("no-store");
  });

  it("uses Workers manual redirects and never forwards a provider redirect", async () => {
    const upstream = vi.fn(async (_url: string, options: RequestInit) => {
      expect(options.redirect).toBe("manual");
      return Response.redirect("https://example.invalid/redirect", 307);
    });
    vi.stubGlobal("fetch", upstream);
    for (const url of [base + "/blocks/latest", "https://example.invalid/api/koios/tip"]) {
      const response = await worker.fetch(new Request(url), env);
      expect(response.status).toBe(502);
      expect(response.headers.has("location")).toBe(false);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("example.invalid");
    }
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("keeps failed upstream URLs out of responses and logs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.stubGlobal("fetch", async (url: string) => { throw new Error("Unavailable " + url); });
      const response = await worker.fetch(new Request(base + "/blocks/latest"), env);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain(env.DEMETER_API_KEY);
      expect(log).not.toHaveBeenCalled();
      vi.stubGlobal("fetch", async (url: string) => new Response(url, { status: 503 }));
      const outage = await worker.fetch(new Request(base + "/blocks/latest"), env);
      expect(outage.status).toBe(503);
      expect(outage.headers.get("cache-control")).toBe("no-store");
      expect(await outage.text()).not.toContain(env.DEMETER_API_KEY);
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain(env.DEMETER_API_KEY);
    } finally {
      log.mockRestore();
    }
  });

  it("passes signed transaction bytes through without caching", async () => {
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      expect(options.method).toBe("POST");
      expect(new Headers(options.headers).get("content-type")).toBe("application/cbor");
      expect(await new Response(options.body).bytes()).toEqual(new Uint8Array([1, 2, 3]));
      return new Response("test receipt");
    });
    const result = await worker.fetch(new Request(base + "/tx/submit", {
      method: "POST", headers: { "content-type": "application/cbor" }, body: new Uint8Array([1, 2, 3]),
    }), env);
    expect(await result.text()).toBe("test receipt");
    expect(result.headers.get("cache-control")).toBe("no-store");
  });
});
