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
