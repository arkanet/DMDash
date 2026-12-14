import type { IncomingMessage, ServerResponse } from "node:http";

// Browser downloads from github.com redirect to a different origin without CORS.
// Accept only versioned DarkMesh release paths, never a caller-provided URL.
export default async function serveFirmware(req: IncomingMessage, res: ServerResponse) {
  const query = new URL(req.url ?? "/", "http://localhost").searchParams;
  const tag = query.get("tag") ?? "";
  const asset = query.get("asset") ?? "";
  if (
    req.method !== "GET" ||
    !/^v\d+\.\d+\.\d+\.[0-9a-f]{7,40}$/.test(tag) ||
    !/^[-\w.]{1,140}\.zip$/.test(asset) ||
    !asset.endsWith("-" + tag.slice(1) + ".zip")
  ) {
    res.writeHead(400).end();
    return;
  }
  try {
    const response = await fetch(
      "https://github.com/emp3r0r7/DarkMesh-Firmware/releases/download/" + tag + "/" + asset,
      { signal: AbortSignal.timeout(20000) },
    );
    const length = Number(response.headers.get("content-length"));
    if (!response.ok || !length || length > 12 * 1024 * 1024) throw Error("Release unavailable");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== length) throw Error("Incomplete release");
    res
      .writeHead(200, {
        "Content-Type": "application/zip",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      })
      .end(bytes);
  } catch {
    res.writeHead(502).end();
  }
}
