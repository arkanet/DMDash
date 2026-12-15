import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WebFlasher from "./index";

vi.mock("@core/stores", () => ({ useDeviceStore: () => false }));
const version = "2.7.26.2871161";
const name = "heltec-v4-" + version + ".zip";

function browser(secure = true, userAgent = "Android") {
  const port = { open: vi.fn(), getInfo: () => ({ usbVendorId: 123, usbProductId: 456 }) };
  const getPorts = vi.fn(async () => [port]);
  const requestPort = vi.fn(async () => port);
  const serial = Object.assign(new EventTarget(), { getPorts, requestPort });
  vi.stubGlobal("isSecureContext", secure);
  vi.stubGlobal("navigator", { ...navigator, userAgent, serial });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith("/releases")
          ? [
              {
                tag_name: "v" + version,
                assets: [{ name, digest: "sha256:" + "a".repeat(64), size: 123 }],
              },
            ]
          : [{ platformioTarget: "heltec-v4", architecture: "esp32-s3", displayName: "Heltec V4" }],
      ),
    ),
  );
  return { port, serial, requestPort, getPorts };
}
const detect = () => screen.queryByRole("button", { name: "Auto-detect USB" });
const choose = () => screen.findByRole("button", { name: "Select USB port" });
afterEach(() => vi.unstubAllGlobals());

it.each(["no API", "insecure", "permission policy"])(
  "keeps ZIP downloads without serial controls (%s)",
  async (mode) => {
    const { requestPort, getPorts } = browser(mode !== "insecure", "Windows");
    if (mode === "no API") vi.stubGlobal("navigator", { ...navigator, serial: undefined });
    if (mode === "permission policy")
      getPorts.mockRejectedValue(new DOMException("Denied", "SecurityError"));
    render(<WebFlasher />);
    await screen.findByText(/Web Serial unavailable|Serial access blocked/);
    expect(detect()).toBeNull();
    expect(screen.queryByText(/Serial monitor/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Read ESP chip" })).toBeNull();
    await screen.findByRole("option", { name: /heltec-v4/ });
    fireEvent.change(screen.getByLabelText("Hardware"), { target: { value: "heltec-v4" } });
    expect(screen.getByRole("link", { name: /ZIP/ }).getAttribute("href")).toBe(
      "https://github.com/emp3r0r7/DarkMesh-Firmware/releases/download/v" + version + "/" + name,
    );
    expect(requestPort).not.toHaveBeenCalled();
    if (mode !== "permission policy") expect(getPorts).not.toHaveBeenCalled();
  },
);

it("supports Android and updates granted ports without prompting or opening a device", async () => {
  const { serial, requestPort, getPorts, port } = browser();
  const view = render(<WebFlasher />);
  await waitFor(() => expect(detect()).toBeEnabled());
  expect(screen.getByText(/Serial monitor/)).toBeVisible();
  getPorts.mockResolvedValue([]);
  act(() => {
    serial.dispatchEvent(new Event("disconnect"));
  });
  await choose();
  expect(detect()).toBeNull();
  getPorts.mockResolvedValue([port]);
  act(() => {
    serial.dispatchEvent(new Event("connect"));
  });
  await waitFor(() => expect(detect()).toBeEnabled());
  expect(requestPort).not.toHaveBeenCalled();
  expect(port.open).not.toHaveBeenCalled();
  view.unmount();
  const count = getPorts.mock.calls.length;
  serial.dispatchEvent(new Event("connect"));
  await Promise.resolve();
  expect(getPorts).toHaveBeenCalledTimes(count);
});

it("allows a first grant and reuses the selected port without a second chooser", async () => {
  const { requestPort, port, getPorts } = browser();
  getPorts.mockResolvedValueOnce([]);
  render(<WebFlasher />);
  const button = await choose();
  expect(requestPort).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(detect()).toBeEnabled());
  expect(port.open).not.toHaveBeenCalled();
  port.open.mockRejectedValue(new Error("Busy"));
  fireEvent.click(detect()!);
  await waitFor(() => expect(port.open).toHaveBeenCalled());
  expect(requestPort).toHaveBeenCalledOnce();
});

it("keeps the chooser available after cancellation and ignores a late enumeration", async () => {
  const { getPorts, requestPort, serial, port } = browser();
  let resolve!: (ports: (typeof port)[]) => void;
  getPorts
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValue([]);
  requestPort.mockRejectedValueOnce(new DOMException("Cancelled", "NotFoundError"));
  render(<WebFlasher />);
  await waitFor(() => expect(getPorts).toHaveBeenCalled());
  act(() => {
    serial.dispatchEvent(new Event("disconnect"));
  });
  const button = await choose();
  await act(async () => resolve([port]));
  expect(detect()).toBeNull();
  fireEvent.click(button);
  await screen.findByText(/Selection cancelled/);
  expect(await choose()).toBeEnabled();
  expect(detect()).toBeNull();
});

it("does not mistake a disconnected grant for an available port", async () => {
  const { port, requestPort } = browser();
  Object.assign(port, { connected: false });
  render(<WebFlasher />);
  expect(await choose()).toBeEnabled();
  expect(detect()).toBeNull();
  expect(requestPort).not.toHaveBeenCalled();
});

it("respects a blocked chooser and rechecks on retry", async () => {
  const { getPorts, requestPort } = browser();
  getPorts.mockResolvedValueOnce([]);
  requestPort.mockRejectedValueOnce(new DOMException("Denied", "SecurityError"));
  render(<WebFlasher />);
  fireEvent.click(await choose());
  await screen.findByText(/Serial access blocked/);
  expect(detect()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(detect()).toBeEnabled());
  expect(requestPort).toHaveBeenCalledOnce();
});
