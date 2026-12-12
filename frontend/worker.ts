interface WorkerEnv {
  readonly ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  readonly DEMETER_API_KEY?: string;
}

const PREPROD_PROXY_PREFIX = "/api/preprod/api/v0";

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

    if (url.pathname === PREPROD_PROXY_PREFIX || url.pathname.startsWith(`${PREPROD_PROXY_PREFIX}/`)) {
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

      const apiKey = env.DEMETER_API_KEY?.trim() ?? "";
      if (apiKey.length === 0) {
        return jsonError(503, "Hosted Preprod proxy secret is not configured");
      }

      const restPath = url.pathname.slice(PREPROD_PROXY_PREFIX.length) || "/";
      const isRead = request.method === "GET" || request.method === "HEAD";
      const isTxSubmit = request.method === "POST" && restPath === "/tx/submit";

      if (!isRead && !isTxSubmit) {
        return jsonError(405, "Method not allowed on Preprod proxy");
      }

      const upstreamBase = /^https?:\/\//i.test(apiKey)
        ? apiKey.replace(/\/+$/, "").replace(/\/api\/v0$/, "")
        : `https://${apiKey}.cardano-preprod.blockfrost-m1.demeter.run`;
      const upstreamUrl = `${upstreamBase}/api/v0${restPath}${url.search}`;

      const forwardHeaders = new Headers();
      const accept = request.headers.get("accept");
      if (accept) forwardHeaders.set("accept", accept);
      const contentType = request.headers.get("content-type");
      if (contentType) forwardHeaders.set("content-type", contentType);

      const upstreamRes = await fetch(upstreamUrl, {
        method: request.method,
        headers: forwardHeaders,
        body: isTxSubmit ? request.body : undefined,
      });

      if (!upstreamRes.ok && upstreamRes.status >= 500) {
        console.error(
          JSON.stringify({
            event: "preprod_proxy_upstream_error",
            status: upstreamRes.status,
            path: restPath,
          }),
        );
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
