import { create } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { expect, it } from "vitest";
import {
  getDisplayedLoraOverrideFrequency,
  getLoraNumChannels,
  getLoraPresetName,
} from "./loraConfig";
import { loraPresets, presetRegion } from "./loraPresets";

const P = Protobuf.Config.Config_LoRaConfig_ModemPreset;
const R = Protobuf.Config.Config_LoRaConfig_RegionCode;

it("uses conservative defaults and compares dotted versions numerically", () => {
  expect(loraPresets(R.US).presets).toHaveLength(7);
  expect(loraPresets(R.US, "unknown").presets).toHaveLength(7);
  expect(loraPresets(R.US, "2.7.15-ghost").presets).not.toContain(P.LONG_TURBO);
  expect(loraPresets(R.US, "2.7.26.54e0d8d").presets).toContain(P.LONG_TURBO);
  expect(loraPresets(R.US, "2.7.26.54e0d8d").presets).not.toContain(P.MEDIUM_TURBO);
  expect(loraPresets(R.US, "v2.10.0-beta").presets).toContain(P.MEDIUM_TURBO);
  expect(loraPresets(R.EU_868, "2.7.26").presets).toHaveLength(7);
  expect(loraPresets(R.EU_868, "2.8").presets).toHaveLength(11);
  expect(loraPresets(R.EU_868, "2.8.3").presets).not.toContain(P.SHORT_TURBO);
  expect(loraPresets(R.ITU1_2M, "2.8.3").presets).toEqual([P.TINY_FAST, P.TINY_SLOW]);
  expect(loraPresets(R.ITU1_70CM, "2.8.3").licensedOnly).toBe(true);
});

it("respects advertised restrictions, zero IDs, duplicate IDs and unknown future IDs", () => {
  const map = create(Protobuf.Mesh.LoRaRegionPresetMapSchema, {
    regionGroups: [{ region: R.US, groupIndex: 0 }],
    groups: [{ presets: [0, 16, 16, 99], defaultPreset: 16 }],
  });
  expect(loraPresets(R.US, undefined, map)).toMatchObject({ presets: [0, 16], defaultPreset: 16 });
  expect(loraPresets(R.EU_868, "2.8.1", map).presets).toContain(P.LITE_FAST);
  map.groups[0]!.presets = [99];
  expect(loraPresets(R.US, "2.8.1", map).presets).toEqual([]);
});

it.each([
  [R.EU_866, P.LITE_FAST, "LiteFast", 4, 865.7],
  [R.EU_N_868, P.NARROW_SLOW, "NarrowSlow", 3, 869.442],
  [R.US, P.MEDIUM_TURBO, "MediumTurbo", 52, 902.25],
  [R.ITU1_2M, P.TINY_FAST, "TinyFast", 100, 144.01],
  [R.ITU1_70CM, P.NARROW_FAST, "NarrowFast", 100, 430.05],
] as const)(
  "previews region %i preset %i using firmware spacing and padding",
  (region, modemPreset, name, count, mhz) => {
    const config = create(Protobuf.Config.Config_LoRaConfigSchema, {
      usePreset: true,
      region,
      modemPreset,
      channelNum: 1,
    });
    expect(getLoraPresetName(modemPreset)).toBe(name);
    expect(getLoraNumChannels(config)).toBe(count);
    expect(getDisplayedLoraOverrideFrequency(config)).toBe(mhz);
    expect(presetRegion(region, modemPreset)).toBe(region);
  },
);
