import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebFlasher from "./index";

vi.mock("@core/stores", () => ({ useDeviceStore: () => false }));

const stable = "2.7.26.54e0d8d";
const alpha = "2.8.3.65961e2";
const heltec = { board: "heltec-v4", platform: "esp32s3" };
const rak = { board: "rak4631", platform: "nrf52840" };
function setup(manifest: (version: string) => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/deviceHardware"))
        return Response.json([
          { platformioTarget: heltec.board, architecture: "esp32-s3", displayName: "Heltec V4" },
          { platformioTarget: rak.board, architecture: rak.platform, displayName: "RAK4631" },
          { platformioTarget: "linux", architecture: "portduino" },
        ]);
      if (url.endsWith("/releases"))
        return Response.json([
          {
            tag_name: "v" + stable,
            assets: [
              {
                name: heltec.board + "-" + stable + ".zip",
                digest: "sha256:" + "a".repeat(64),
                size: 123,
              },
            ],
          },
        ]);
      if (url.endsWith("/firmware/list"))
        return Response.json({
          releases: { stable: [{ id: "v" + stable }], alpha: [{ id: "v" + alpha }] },
        });
      if (url.includes("source=nightly")) return new Response(null, { status: 404 });
      const params = new URL(url, "https://localhost").searchParams;
      if (
        url.startsWith("/api/firmware?source=release&") &&
        params.get("asset") === "firmware-" + params.get("tag") + ".json"
      )
        return manifest(params.get("tag")!);
      throw Error("Unexpected request " + url);
    }),
  );
  render(<WebFlasher />);
  return {
    board: screen.getByLabelText("Hardware") as HTMLSelectElement,
    release: screen.getByLabelText("Release"),
    prepare: screen.getByRole("button", { name: "Prepare firmware" }),
    source: (name: string) => fireEvent.click(screen.getByRole("button", { name })),
  };
}

describe("Web Flasher board selection", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps a shared model and limits downloads to exact matches for each release", async () => {
    const { board, release, prepare, source } = setup(async (version) =>
      Response.json({
        version,
        targets: version === stable ? [heltec, rak, { board: "pico2", platform: "rp2350" }] : [rak],
      }),
    );
    await waitFor(() => expect(board.options).toHaveLength(2));
    fireEvent.change(board, { target: { value: heltec.board } });
    source("Meshtastic");
    await waitFor(() => expect(prepare).toBeEnabled());
    expect(board.value).toBe(heltec.board);
    expect(board.options).toHaveLength(3);
    fireEvent.change(release, { target: { value: alpha } });
    await screen.findByText(/Board unavailable/);
    expect(prepare).toBeDisabled();
    fireEvent.change(board, { target: { value: rak.board } });
    expect(prepare).toBeEnabled();
    source("DarkMesh");
    expect(prepare).toBeDisabled();
    fireEvent.change(board, { target: { value: heltec.board } });
    expect(prepare).toBeEnabled();
  });
  it("keeps hardware selectable after a missing manifest and retries the same release", async () => {
    let fail = true;
    const { board, prepare, source } = setup(async (version) =>
      fail ? new Response(null, { status: 404 }) : Response.json({ version, targets: [rak] }),
    );
    source("Meshtastic");
    const retry = await screen.findByText("Retry");
    expect(board).toBeEnabled();
    expect(board.options).toHaveLength(3);
    fireEvent.change(board, { target: { value: rak.board } });
    expect(prepare).toBeDisabled();
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(prepare).toBeEnabled());
    expect(board.value).toBe(rak.board);
  });
  it("does not apply an older manifest arriving after a release change", async () => {
    let finish!: (value: Response) => void;
    const slow = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { board, release, prepare, source } = setup(async (version) =>
      version === stable ? slow : Response.json({ version, targets: [rak] }),
    );
    source("Meshtastic");
    await screen.findByText("Stable · " + stable);
    expect(board).toBeEnabled();
    fireEvent.change(board, { target: { value: heltec.board } });
    fireEvent.change(release, { target: { value: alpha } });
    await screen.findByText(/Board unavailable/);
    finish(Response.json({ version: stable, targets: [heltec] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(prepare).toBeDisabled();
    expect(screen.getByText(/Board unavailable/)).toBeVisible();
  });
});
