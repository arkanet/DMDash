import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import type { Device } from "@core/stores";
import Discovery, { RestoreNotice, ScanProgress } from "./Discovery";
import * as discovery from "./scan";

const { observeRadio, Preset, useScan } = discovery;
let radio: Device;
vi.mock("@core/stores", () => ({ useDevice: () => radio, useNodeDB: () => ({}) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

function setupRadio() {
  const link = {
    events: {
      onMyNodeInfo: { subscribe: (fn: Function) => fn({ myNodeNum: 42 }) },
      onChannelPacket: { subscribe: (fn: Function) => fn({ index: 0 }) },
      onConfigPacket: { subscribe: (fn: Function) => fn({ payloadVariant: { case: "lora" } }) },
    },
    setConfig: vi.fn(),
  };
  observeRadio(link as unknown as NonNullable<Device["connection"]>, vi.fn(), false);
  radio = {
    connection: link,
    connectionId: 7,
    connectionPhase: "configured",
    myNodeNum: 42,
    changeRegistry: { changes: new Map() },
    config: {
      lora: create(Protobuf.Config.Config_LoRaConfigSchema, {
        region: 3,
        usePreset: true,
        modemPreset: Preset.MEDIUM_FAST,
        channelNum: 1,
      }),
    },
    channels: new Map([[0, { role: 1, settings: { name: "Test", psk: new Uint8Array(16) } }]]),
    pendingSettingsChanges: true,
  } as unknown as Device;
  return link;
}

it("validates custom seconds for listening and scanning and preserves the fixed options", () => {
  setupRadio();
  radio.pendingSettingsChanges = false;
  const scan = vi.spyOn(discovery, "scan").mockResolvedValue(undefined);
  try {
    render(<Discovery />);
    const duration = screen.getByRole("combobox", { name: "Seconds / preset" });
    expect(duration).toHaveValue("60");
    fireEvent.change(duration, { target: { value: "custom" } });
    const input = screen.getByRole("spinbutton", { name: /Seconds per preset/ });
    const listen = screen.getByRole("button", { name: "Listen" });
    expect(listen).toBeDisabled();
    for (const value of ["9", "3601", "10.5"]) {
      fireEvent.change(input, { target: { value } });
      expect(listen).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent(/whole number/);
    }
    for (const value of ["10", "3600", "47"]) {
      fireEvent.change(input, { target: { value } });
      expect(listen).toBeEnabled();
    }
    fireEvent.click(listen);
    expect(scan).toHaveBeenLastCalledWith(radio, [], 47, expect.anything());
    fireEvent.change(duration, { target: { value: "120" } });
    expect(screen.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(listen);
    expect(scan).toHaveBeenLastCalledWith(radio, [], 120, expect.anything());
    fireEvent.change(duration, { target: { value: "custom" } });
    const custom = screen.getByRole("spinbutton");
    expect(custom).toHaveValue(47);
    fireEvent.click(screen.getByRole("checkbox", { name: "LONG_FAST" }));
    const start = screen.getByRole("button", { name: "Start scan" });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Allow temporary/ }));
    fireEvent.change(custom, { target: { value: "" } });
    expect(start).toBeDisabled();
    fireEvent.change(custom, { target: { value: "75" } });
    fireEvent.click(start);
    expect(scan).toHaveBeenLastCalledWith(radio, [Preset.LONG_FAST], 75, expect.anything());
  } finally {
    scan.mockRestore();
  }
});

it("lets users choose all seven presets before the radio is ready, and checks consent again if the selection changes", () => {
  const link = setupRadio();
  const { rerender } = render(<Discovery />);
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(7);
  for (const box of boxes) {
    fireEvent.click(box);
    expect(box).toBeChecked();
  }
  expect(screen.getByText(/Save or discard pending changes/)).toBeVisible();
  expect(screen.getByText(/cannot watch BLE advertisements/)).toBeVisible();
  observeRadio(radio.connection!, vi.fn(), true);
  rerender(<Discovery />);
  expect(screen.getByText(/BLE advertisement monitoring available/)).toBeVisible();
  expect(screen.queryByText(/cannot watch BLE advertisements/)).toBeNull();
  const start = screen.getByRole("button", { name: "Start scan" });
  expect(start).toBeDisabled();
  radio.pendingSettingsChanges = false;
  rerender(<Discovery />);
  expect(screen.getByText(/Custom CH0/)).toBeVisible();
  expect(start).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Allow temporary/ }));
  expect(start).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "MEDIUM_FAST" }));
  expect(start).toBeDisabled();
  expect(link.setConfig).not.toHaveBeenCalled();
  const key = "darkmesh.discovery.restore.42";
  radio.config.lora!.channelNum = 0;
  localStorage.setItem(
    key,
    JSON.stringify({
      region: 3,
      modemPreset: Preset.MEDIUM_FAST,
      channelNum: 1,
      txEnabled: true,
      plan: {
        self: 42,
        start: 1,
        targets: [Preset.LONG_FAST, Preset.MEDIUM_FAST, Preset.MEDIUM_SLOW, Preset.SHORT_SLOW],
        next: 1,
        seconds: 300,
      },
    }),
  );
  localStorage.setItem(
    "darkmesh.discovery.history.42",
    JSON.stringify([{ self: 42, start: 1, results: [{ label: "LONG_FAST", seconds: 300 }] }]),
  );
  rerender(<Discovery />);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: /Resume from 2\/4.*MEDIUM_FAST.*300 s/ }));
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("MEDIUM_FAST → MEDIUM_SLOW → SHORT_SLOW"),
  );
  expect(screen.getByRole("button", { name: "Check and restore" })).toBeEnabled();
  expect(link.setConfig).not.toHaveBeenCalled();
  confirm.mockRestore();
  localStorage.clear();
  radio.config.lora!.channelNum = 1;
  act(() =>
    useScan.setState({
      restored: {
        self: 42,
        modemPreset: Preset.MEDIUM_FAST,
        region: 3,
        channelNum: 1,
        txEnabled: false,
        manual: true,
      },
    }),
  );
  rerender(<RestoreNotice device={radio} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    /LoRa restore verified.*MEDIUM_FAST.*slot 1.*TX OFF.*Scan interrupted/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status")).toBeNull();
});

const reconnect = vi.fn();
const canRetry = vi.fn().mockReturnValue(false);
vi.mock("@app/pages/Connections/useConnections", () => ({
  useConnections: () => ({
    connections: [{ id: 7, type: "bluetooth", deviceId: "paired", status: "error" }],
    reselectBluetooth: reconnect,
    canRetryBluetooth: canRetry,
  }),
}));

it.each(["tune", "restore"] as const)(
  "keeps %s in the same dialog while Bluetooth needs a click",
  async (phase) => {
    vi.stubGlobal("navigator", { ...navigator, bluetooth: { requestDevice: vi.fn() } });
    const paused = vi.fn();
    const original = useScan.getState();
    const proto = HTMLDialogElement.prototype;
    const show = proto.showModal,
      close = proto.close;
    proto.showModal = function () {
      this.open = true;
    };
    proto.close = function () {
      this.open = false;
    };
    useScan.setState({
      phase,
      label: "MEDIUM_FAST",
      waiting: { id: 7, self: 42, record: vi.fn() },
      paused,
      pausedSession: {
        self: 42,
        start: 12345,
        results: [],
        stopped: true,
        bluetooth: [{ phase, preset: "MEDIUM_FAST", events: [{ ms: 60000, event: "timeout" }] }],
      },
      left: 0,
    });
    const view = render(<ScanProgress />);
    try {
      expect(screen.getByText(/Paused · Bluetooth/)).toBeVisible();
      expect(screen.queryByText(/Waiting for radio settings/)).toBeNull();
      const createUrl = vi.fn().mockReturnValue("blob:test");
      vi.stubGlobal("URL", { createObjectURL: createUrl, revokeObjectURL: vi.fn() });
      const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      fireEvent.click(screen.getByRole("button", { name: "Export BLE diagnostics" }));
      const report = JSON.parse(await createUrl.mock.calls[0]![0].text());
      expect(report).toEqual({
        bluetooth: [{ phase, preset: "MEDIUM_FAST", events: [{ ms: 60000, event: "timeout" }] }],
      });
      expect(download).toHaveBeenCalledOnce();
      download.mockRestore();
      reconnect.mockResolvedValueOnce(false);
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Reconnect and continue" })),
      );
      expect(reconnect).toHaveBeenCalledWith(
        7,
        false,
        expect.any(AbortSignal),
        expect.any(Function),
      );
      expect(screen.getByRole("alert")).toBeVisible();
      canRetry.mockReturnValue(true);
      view.rerender(<ScanProgress />);
      expect(screen.getByRole("button", { name: "Reselect Bluetooth radio" })).toBeEnabled();
      reconnect.mockResolvedValueOnce(false);
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Reconnect and continue" })),
      );
      expect(reconnect).toHaveBeenLastCalledWith(7, true, undefined, expect.any(Function));
      canRetry.mockReturnValue(false);
      view.rerender(<ScanProgress />);
      if (phase === "tune") {
        reconnect.mockImplementationOnce(
          (_id, _cached, signal) =>
            new Promise((_, reject) =>
              signal.addEventListener("abort", () =>
                reject(new DOMException("cancelled", "AbortError")),
              ),
            ),
        );
        fireEvent.click(screen.getByRole("button", { name: "Reconnect and continue" }));
        expect(screen.getByText(/Waiting up to 30 s/)).toBeVisible();
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel wait" })));
        expect(screen.getByRole("alert")).toHaveTextContent(/Wait stopped/);
      } else {
        reconnect.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
        await act(async () =>
          fireEvent.click(screen.getByRole("button", { name: "Reconnect and continue" })),
        );
        expect(screen.getByRole("alert")).toHaveTextContent(/No response/);
      }
      expect(screen.queryByRole("button", { name: "Reconnect and continue" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Reload and reconnect" }));
      expect(screen.getByRole("alert")).toHaveTextContent(/Cannot verify the checkpoint/);
      expect(screen.getByRole("alert")).toBeVisible();
      expect(paused).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Close and keep backup" }));
      expect(paused).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      useScan.setState(original, true);
      proto.showModal = show;
      proto.close = close;
      vi.unstubAllGlobals();
    }
  },
);

it("updates the list on handshake and drops selections excluded by the radio", () => {
  setupRadio();
  radio.pendingSettingsChanges = false;
  const view = render(<Discovery />);
  expect(screen.queryByText(/LITE_FAST/)).toBeNull();
  radio.metadata = new Map([
    [0, create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.8.3.65961e2" })],
  ]);
  view.rerender(<Discovery />);
  fireEvent.click(screen.getByRole("checkbox", { name: /LITE_FAST.*EU_866/ }));
  expect(screen.getByRole("button", { name: "Start scan" })).toBeDisabled();
  radio.regionPresets = create(Protobuf.Mesh.LoRaRegionPresetMapSchema, {
    regionGroups: [{ region: 3, groupIndex: 0 }],
    groups: [{ presets: [4, 0] }],
  });
  view.rerender(<Discovery />);
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(screen.queryByText(/LITE_FAST/)).toBeNull();
  expect(screen.getByRole("button", { name: "Listen" })).toBeEnabled();
});
