import type { IncomingMessage, ServerResponse } from "node:http";

// The upstream buckets restrict browser origins. Only proxy known releases and
// file types, never a caller-provided URL or a redirect to another host.
function meshtasticUrl(source: string, version: string, asset: string) {
  if (source !== "release" && source !== "nightly") return;
  const nightly = source === "nightly";
  const origin = nightly ? "https://nightly.meshtastic.org" : "https://release.meshtastic.org";
  if (nightly && !version && asset === "index.json") return origin + "/" + asset;
  if (!/^\d+\.\d+\.\d+\.[0-9a-f]{7,40}$/.test(version) || asset.length > 180) return;
  const board =
    /^(firmware|littlefs)-([\w.-]+)-(\d+\.\d+\.\d+\.[0-9a-f]+)\.(mt\.json|factory\.bin|bin|uf2)$/.exec(
      asset,
    );
  if (
    asset !== "firmware-" + version + ".json" &&
    !/^mt-esp32(?:s[23]|c[36])?-ota\.bin$/.test(asset) &&
    !(board && board[3] === version && (board[1] === "firmware" || board[4] === "bin"))
  )
    return;
  return origin + (nightly ? "/" : "/" + version + "/") + asset;
}

async function serveMeshtastic(res: ServerResponse, url: string) {
  const json = url.endsWith(".json");
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(json ? 10000 : 25000),
    });
    if (!response.ok) {
      res.writeHead(response.status === 404 ? 404 : 502).end();
      return;
    }
    const limit = json ? 512 * 1024 : 16 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > limit) throw Error("Size");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > limit) throw Error("Size");
    if (json) JSON.parse(bytes.toString("utf8"));
    res
      .writeHead(200, {
        "Content-Type": json ? "application/json" : "application/octet-stream",
        "Cache-Control": url.includes("nightly.meshtastic.org")
          ? "no-store"
          : "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      })
      .end(bytes);
  } catch {
    res.writeHead(502).end();
  }
}

export default async function serveFirmware(req: IncomingMessage, res: ServerResponse) {
  const query = new URL(req.url ?? "/", "http://localhost").searchParams;
  const tag = query.get("tag") ?? "";
  const asset = query.get("asset") ?? "";
  if (req.method !== "GET") {
    res.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  const source = query.get("source");
  if (source !== null) {
    const url = meshtasticUrl(source, tag, asset);
    if (!url) {
      res.writeHead(400).end();
      return;
    }
    return serveMeshtastic(res, url);
  }
  if (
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
