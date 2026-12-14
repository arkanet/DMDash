import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import serveFirmware from "../../../../../api/firmware";

const tag = "2.7.26.54e0d8d";
async function request(source: string, asset: string, version = tag) {
  const url = "/api/firmware?" + new URLSearchParams({ source, tag: version, asset });
  const result = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
  await serveFirmware(
    { url, method: "GET" } as IncomingMessage,
    result as unknown as ServerResponse,
  );
  return result.writeHead.mock.calls[0]?.[0];
}

describe("Meshtastic firmware delivery", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses fixed origins for release catalogues, manifests, flash parts and nightly builds", async () => {
    const fetcher = vi.fn(async () => Response.json({ version: tag }));
    vi.stubGlobal("fetch", fetcher);
    for (const name of [
      "firmware-" + tag + ".json",
      "firmware-heltec-v4-" + tag + ".mt.json",
      "firmware-heltec-v4-" + tag + ".bin",
      "firmware-heltec-v4-" + tag + ".factory.bin",
      "littlefs-heltec-v4-" + tag + ".bin",
      "mt-esp32s3-ota.bin",
      "firmware-rak4631-" + tag + ".uf2",
    ]) {
      expect(await request("release", name)).toBe(200);
      expect(fetcher).toHaveBeenLastCalledWith(
        "https://release.meshtastic.org/" + tag + "/" + name,
        expect.objectContaining({ redirect: "error" }),
      );
    }
    expect(await request("nightly", "index.json", "")).toBe(200);
    expect(fetcher).toHaveBeenLastCalledWith(
      "https://nightly.meshtastic.org/index.json",
      expect.anything(),
    );
    const manifest = "firmware-" + tag + ".json";
    expect(await request("nightly", manifest)).toBe(200);
    expect(fetcher).toHaveBeenLastCalledWith(
      "https://nightly.meshtastic.org/" + manifest,
      expect.anything(),
    );
  });
  it("rejects other sources, foreign versions, paths and unsupported files before fetching", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await request("other", "firmware-" + tag + ".json")).toBe(400);
    for (const name of [
      "../index.json",
      "firmware-x-2.8.3.65961e2.bin",
      "firmware-x-" + tag + ".elf",
      "index.json",
      "https://example.org/a.bin",
    ])
      expect(await request("release", name)).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("distinguishes missing manifests from malformed responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response("<html/>")),
    );
    expect(await request("release", "firmware-" + tag + ".json")).toBe(404);
    expect(await request("release", "firmware-" + tag + ".json")).toBe(502);
  });
});
