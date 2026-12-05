import { createServer, request } from "node:http";
import { isIP } from "node:net";

const publicOrigin = new URL(process.env.NEXUS_ORIGIN);
const publicHost = publicOrigin.host;
const maxBody = 7_100_000;
const requestWindows = new Map();
const taskId = "[0-9a-fA-F-]{36}";
const workspaceReads = new RegExp("^/api/workspace/(?:account|tasks(?:/" + taskId + ")?)$");
const workspaceWrites = new RegExp("^/api/workspace/(?:account/(?:register|login|logout)|tasks(?:/" + taskId + "/updates)?)$");

function limited(key, ceiling, now) {
  const bucket = requestWindows.get(key);
  if (!bucket || now >= bucket.expires) {
    requestWindows.set(key, { count: 1, expires: now + 60_000 });
    return false;
  }
  return ++bucket.count > ceiling;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of requestWindows) if (bucket.expires <= now) requestWindows.delete(key);
}, 60_000).unref();

function reply(response, code, message, headers = {}) {
  response.writeHead(code, {"Content-Type":"application/json","Cache-Control":"no-store",...headers})
    .end(JSON.stringify({message}));
}

const server = createServer((incoming, outgoing) => {
  const host = incoming.headers.host;
  if (host !== publicHost) return reply(outgoing, 421, "Unknown site.");
  const raw = incoming.url ?? "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return reply(outgoing, 400, "Invalid URL.");
  const path = raw.split("?")[0];
  const get = incoming.method === "GET" || incoming.method === "HEAD";
  const post = incoming.method === "POST";
  {
    const readable = ["/api/health","/api/capabilities","/api/models"].includes(path)
      || /^\/api\/models\/[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/versions(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)?)?$/.test(path)
      || workspaceReads.test(path);
    if (!(get && readable || post && (workspaceWrites.test(path) || path === "/api/inference")))
      return reply(outgoing, 404, "This endpoint is unavailable in the public demo.");
    if (post) {
      if (incoming.headers.origin !== publicOrigin.origin)
        return reply(outgoing, 403, "Open the demo website to submit a request.");
      const forwarded = incoming.headers["x-nexus-client-ip"];
      const client = typeof forwarded === "string" && isIP(forwarded) ? forwarded : "local";
      const job = path === "/api/inference" || path === "/api/workspace/tasks";
      const auth = path.startsWith("/api/workspace/account/");
      const bucket = job ? "compute" : auth ? "account" : "updates";
      const now = Date.now();
      if (limited(bucket, job ? 45 : 100, now)
          || limited(bucket + ":" + client, job ? 15 : 20, now)) {
        return reply(outgoing, 429, "The demo is busy. Try again in a minute.", {"Retry-After":"60"});
      }
    }
  }
  if (Number(incoming.headers["content-length"]) > maxBody) return reply(outgoing, 413, "Request too large.");

  const headers = {...incoming.headers};
  delete headers.forwarded;
  delete headers["x-forwarded-for"];
  delete headers["x-forwarded-port"];
  delete headers["x-forwarded-prefix"];
  headers["x-forwarded-host"] = host;
  delete headers["x-nexus-client-ip"];
  headers["x-forwarded-proto"] = "https";
  const upstream = request({
    host:"api", port:8080, path:raw, method:incoming.method,
    headers, timeout:90_000,
  }, response => {
    outgoing.writeHead(response.statusCode ?? 502, {
      ...response.headers, "X-Content-Type-Options":"nosniff", "Cache-Control":"no-store",
    });
    response.pipe(outgoing);
  });
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (!outgoing.headersSent) reply(outgoing, 502, "Nexus AI is starting. Please try again.");
    else if (!outgoing.writableEnded) outgoing.destroy();
  });
  let bytes = 0;
  incoming.on("data", chunk => {
    bytes += chunk.length;
    if (bytes > maxBody && !upstream.destroyed) {
      if (!outgoing.headersSent) reply(outgoing, 413, "Request too large.");
      upstream.destroy();
    }
  });
  incoming.on("aborted", () => upstream.destroy());
  outgoing.on("close", () => { if (!outgoing.writableEnded) upstream.destroy(); });
  incoming.pipe(upstream);
});
server.listen(8080, "0.0.0.0", () => console.log("Nexus AI API gateway listening"));
