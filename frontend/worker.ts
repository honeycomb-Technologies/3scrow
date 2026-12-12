interface WorkerEnv {
  readonly ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  readonly DEMETER_API_KEY?: string;
}

const PREPROD_PROXY_PREFIX = "/api/preprod/api/v0";
const KOIOS_PREFIX = "/api/koios/";
const KOIOS_READS = new Set(["tip", "epoch_params", "asset_addresses", "asset_info"]);
const KOIOS_POSTS = new Set([
  "address_info", "address_txs", "account_info", "block_info", "tx_info", "tx_cbor", "ogmios", "submittx",
]);

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ status_code: status, error }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    const koios = url.pathname.startsWith(KOIOS_PREFIX);
    if (koios || url.pathname === PREPROD_PROXY_PREFIX || url.pathname.startsWith(`${PREPROD_PROXY_PREFIX}/`)) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "content-type, accept, project_id",
            "access-control-max-age": "600",
          },
        });
      }

      const restPath = url.pathname.slice(koios ? KOIOS_PREFIX.length : PREPROD_PROXY_PREFIX.length);
      const isRead = request.method === "GET" || request.method === "HEAD";
      const isPost = request.method === "POST";
      let upstreamUrl: string;
      if (koios) {
        if (!(isRead && KOIOS_READS.has(restPath)) && !(isPost && KOIOS_POSTS.has(restPath))) {
          return jsonError(405, "Method or path not allowed on public Koios proxy");
        }
        upstreamUrl = `https://preprod.koios.rest/api/v1/${restPath}${url.search}`;
      } else {
        const apiKey = env.DEMETER_API_KEY?.trim() ?? "";
        if (!apiKey) return jsonError(503, "Hosted Preprod proxy secret is not configured");
        if (!isRead && !(isPost && restPath === "/tx/submit")) {
          return jsonError(405, "Method not allowed on Preprod proxy");
        }
        const upstreamBase = /^https?:\/\//i.test(apiKey)
          ? apiKey.replace(/\/+$/, "").replace(/\/api\/v0$/, "")
          : `https://${apiKey}.cardano-preprod.blockfrost-m1.demeter.run`;
        upstreamUrl = `${upstreamBase}/api/v0${restPath || "/"}${url.search}`;
      }

      const forwardHeaders = new Headers();
      const accept = request.headers.get("accept");
      if (accept) forwardHeaders.set("accept", accept);
      const contentType = request.headers.get("content-type");
      if (contentType) forwardHeaders.set("content-type", contentType);

      let upstreamRes: Response;
      try {
        upstreamRes = await fetch(upstreamUrl, {
          method: request.method,
          headers: forwardHeaders,
          body: isPost ? request.body : undefined,
          redirect: "manual",
        });
      } catch {
        return jsonError(502, "Could not reach the Preprod provider");
      }
      if (upstreamRes.status >= 300 && upstreamRes.status < 400 && upstreamRes.status !== 304) {
        return jsonError(502, "Unexpected redirect from Preprod provider");
      }

      if (upstreamRes.status >= 500) {
        console.error(
          JSON.stringify({
            event: "preprod_proxy_upstream_error",
            status: upstreamRes.status,
            provider: koios ? "koios" : "demeter",
          }),
        );
        return jsonError(upstreamRes.status, "Preprod provider temporarily unavailable");
      }

      const responseHeaders = new Headers();
      const upstreamContentType = upstreamRes.headers.get("content-type");
      if (upstreamContentType) {
        responseHeaders.set("content-type", upstreamContentType);
      }
      const cacheControl =
        upstreamRes.ok && isRead && restPath === "/epochs/latest/parameters"
          ? "public, max-age=60"
          : "no-store";
      responseHeaders.set("cache-control", cacheControl);

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders,
      });
    }

    return env.ASSETS.fetch(request);
  },
};
