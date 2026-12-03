import { json } from "../../src/http.js";
import { forgeVerify, readForgeBody } from "../../src/forge-protocol.js";

// Bind this private Worker as BOR_FORGE_RUNNER. The tunnel destination is operator configuration.
export default {
  async fetch(request, env) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/rpc") return json({ error: "not_found" }, 404);
    try {
      const endpoint = new URL(env.FORGE_LAB_ENDPOINT);
      if (endpoint.protocol !== "https:" || endpoint.pathname !== "/v1/rpc" || endpoint.username || endpoint.password ||
          endpoint.search || endpoint.hash || !env.FORGE_ACCESS_CLIENT_ID || !env.FORGE_ACCESS_CLIENT_SECRET) throw Error();
      const body = await readForgeBody(request, 12288);
      const signature = request.headers.get("X-BOR-Forge-Signature");
      if (!await forgeVerify(env.BOR_FORGE_BRIDGE_SECRET, body, signature)) return json({ error: "unauthorized" }, 403);
      const upstream = await fetch(endpoint, {
        method: "POST", body, redirect: "error", signal: request.signal,
        headers: { "Content-Type": "application/json", "X-BOR-Forge-Signature": signature,
          "CF-Access-Client-Id": env.FORGE_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": env.FORGE_ACCESS_CLIENT_SECRET },
      });
      if (!upstream.ok) return json({ error: "forge_action_stopped" }, upstream.status);
      const result = await readForgeBody(upstream, 256 * 1024);
      return new Response(result, { status: upstream.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    } catch { return json({ error: "forge_unavailable" }, 503); }
  },
};
