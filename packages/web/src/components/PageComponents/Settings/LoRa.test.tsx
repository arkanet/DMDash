import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LoRa } from "./LoRa";

const metadata = new Map<number, Protobuf.Mesh.DeviceMetadata>();
let remote = false;
vi.mock("@core/stores", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@core/stores")>()),
  useDevice: () => ({ metadata }),
}));
const setChange = vi.fn();
const removeChange = vi.fn();
const schema = Protobuf.Config.Config_LoRaConfigSchema;
const roundTrip = (config: Protobuf.Config.Config_LoRaConfig) =>
  fromBinary(schema, toBinary(schema, config));

function eu868(overrideFrequency: number) {
  return roundTrip(
    create(schema, {
      region: Protobuf.Config.Config_LoRaConfig_RegionCode.EU_868,
      modemPreset: Protobuf.Config.Config_LoRaConfig_ModemPreset.MEDIUM_FAST,
      channelNum: 1,
      usePreset: true,
      overrideFrequency,
      hopLimit: 3,
      txEnabled: true,
    }),
  );
}
let lora: Protobuf.Config.Config_LoRaConfig;
vi.mock("@core/hooks/useConfigTarget.tsx", () => ({
  useConfigTarget: () => ({
    config: { lora },
    isRemote: remote,
    targetNodeNum: 42,
    getEffectiveConfig: () => lora,
    channels: new Map(),
    setChange,
    removeChange,
  }),
}));

it.each(["button", "keyboard"])(
  "keeps override zero after saving via %s and decoding the next EU_868 configuration",
  async (method) => {
    vi.clearAllMocks();
    lora = eu868(869.525);
    expect(lora.overrideFrequency).toBe(869.5250244140625);
    const view = render(<LoRa onFormInit={vi.fn()} />);
    const field = screen.getByLabelText("Override Frequency");
    const button = screen.getByRole("button", { name: "Disable override" });
    expect(field).toHaveValue("869.525");
    if (method === "button") fireEvent.click(button);
    else fireEvent.change(field, { target: { value: "0" } });
    await waitFor(() =>
      expect(setChange).toHaveBeenCalledWith(
        { type: "config", variant: "lora" },
        expect.objectContaining({
          overrideFrequency: 0,
          channelNum: 1,
          modemPreset: 4,
          txEnabled: true,
        }),
        lora,
      ),
    );
    expect(field).toHaveValue("0");
    const saved = setChange.mock.lastCall![1];
    view.unmount();
    lora = roundTrip(create(schema, saved));
    expect(lora.overrideFrequency).toBe(0);
    render(<LoRa onFormInit={vi.fn()} />);
    expect(screen.getByLabelText("Override Frequency")).toHaveValue("0");
    expect(screen.getByText(/869\.525 MHz/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Disable override" })).toBeDisabled();
  },
);

it("leaves a manual float32 override intact when only transmit power changes", async () => {
  vi.clearAllMocks();
  lora = eu868(869.525);
  const { container } = render(<LoRa onFormInit={vi.fn()} />);
  fireEvent.change(container.querySelector("#txPower")!, { target: { value: "12" } });
  await waitFor(() =>
    expect(setChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ txPower: 12, overrideFrequency: lora.overrideFrequency }),
      lora,
    ),
  );
});

it("offers the target firmware presets and switches to EU_866 with Lite Fast", async () => {
  vi.clearAllMocks();
  metadata.set(0, create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.8.3.65961e2" }));
  metadata.set(42, create(Protobuf.Mesh.DeviceMetadataSchema, { firmwareVersion: "2.7.26-ghost" }));
  lora = eu868(0);
  const view = render(<LoRa onFormInit={vi.fn()} />);
  const open = () =>
    fireEvent.keyDown(view.container.querySelector("#modemPreset")!, { key: "ArrowDown" });
  try {
    open();
    const lite = await screen.findByRole("option", { name: "Lite Fast" });
    expect(screen.queryByRole("option", { name: "Medium Turbo" })).toBeNull();
    fireEvent.click(lite);
    await waitFor(() =>
      expect(view.container.querySelector("#region")).toHaveTextContent("EU_866"),
    );
    await waitFor(() =>
      expect(setChange).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ region: 29, modemPreset: 10, txEnabled: true }),
        lora,
      ),
    );
    remote = true;
    view.rerender(<LoRa onFormInit={vi.fn()} />);
    open();
    expect(await screen.findByRole("option", { name: "Medium Fast" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Lite Fast" })).toBeNull();
  } finally {
    remote = false;
    metadata.clear();
  }
});
