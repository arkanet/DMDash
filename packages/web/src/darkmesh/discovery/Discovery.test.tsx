import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import type { Device } from "@core/stores";
import Discovery, { RestoreNotice } from "./Discovery";
import { observeRadio, Preset, useScan } from "./scan";

let radio: Device;
vi.mock("@core/stores", () => ({ useDevice: () => radio, useNodeDB: () => ({}) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

it("lets users choose all seven presets before the radio is ready, and checks consent again if the selection changes", () => {
  const link = {
    events: {
      onMyNodeInfo: { subscribe: (fn: Function) => fn({ myNodeNum: 42 }) },
      onChannelPacket: { subscribe: (fn: Function) => fn({ index: 0 }) },
      onConfigPacket: { subscribe: (fn: Function) => fn({ payloadVariant: { case: "lora" } }) },
    },
    setConfig: vi.fn(),
  };
  observeRadio(link as unknown as NonNullable<Device["connection"]>);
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
  const { rerender } = render(<Discovery />);
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(7);
  for (const box of boxes) {
    fireEvent.click(box);
    expect(box).toBeChecked();
  }
  expect(screen.getByText(/Save or discard pending changes/)).toBeVisible();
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
