import { Protobuf } from "@meshtastic/core";
import { isAtLeastVersion } from "./settingsCapabilities";

const P = Protobuf.Config.Config_LoRaConfig_ModemPreset;
const R = Protobuf.Config.Config_LoRaConfig_RegionCode;
type Region = Protobuf.Config.Config_LoRaConfig_RegionCode;
type Preset = Protobuf.Config.Config_LoRaConfig_ModemPreset;
type MapPacket = Protobuf.Mesh.LoRaRegionPresetMap;

const standard = [
  P.LONG_FAST,
  P.MEDIUM_FAST,
  P.MEDIUM_SLOW,
  P.SHORT_FAST,
  P.SHORT_SLOW,
  P.LONG_MODERATE,
  P.LONG_SLOW,
];
const lite = [P.LITE_FAST, P.LITE_SLOW];
const narrow = [P.NARROW_FAST, P.NARROW_SLOW];
const tiny = [P.TINY_FAST, P.TINY_SLOW];
const eu = [R.EU_868, R.EU_866, R.EU_N_868];
const ham2m = [R.ITU1_2M, R.ITU2_2M, R.ITU3_2M];
const hamUhf = [R.ITU1_70CM, R.ITU2_70CM, R.ITU3_70CM, R.ITU2_125CM];

// Firmware advertises the union for the EU trio, but stores the matching region.
export function presetRegion(region: Region, preset: Preset): Region {
  if (!eu.includes(region)) return region;
  if (lite.includes(preset)) return R.EU_866;
  if (narrow.includes(preset)) return R.EU_N_868;
  return R.EU_868;
}

function profile(region: Region, version?: string, modern = false): Preset[] {
  if (modern) {
    if (eu.includes(region)) return [...standard, ...lite, ...narrow];
    if (ham2m.includes(region)) return tiny;
    if (hamUhf.includes(region)) return narrow;
    if (region === R.UA_868) return [];
    return [...standard, P.SHORT_TURBO, P.LONG_TURBO, P.MEDIUM_TURBO];
  }
  if (region > R.BR_902) return [];
  if (region === R.EU_868 || !isAtLeastVersion(version, [2, 6, 0])) return standard;
  // LONG_TURBO was introduced before the 2.8 regional map (firmware #8985).
  return isAtLeastVersion(version, [2, 7, 17])
    ? [...standard, P.SHORT_TURBO, P.LONG_TURBO]
    : [...standard, P.SHORT_TURBO];
}

export function loraPresets(region: Region, firmware?: string, map?: MapPacket) {
  const version = firmware?.match(/(?:^|[^\d])v?(\d+\.\d+(?:\.\d+)?)/i)?.[1];
  const modern = !!map?.regionGroups.length || isAtLeastVersion(version, [2, 8, 0]);
  const groupFor = (code: Region) => {
    const entry = map?.regionGroups.find((item) => item.region === code);
    return entry && map?.groups[entry.groupIndex];
  };
  const group = groupFor(region);
  const supported = profile(region, version, modern);
  // A missing entry conveys no constraint. Never reinterpret a new wire ID as LONG_FAST.
  const presets = supported.filter((preset) => {
    const target = presetRegion(region, preset);
    return (
      (!group || group.presets.includes(preset)) &&
      (target === region || (groupFor(target)?.presets.includes(preset) ?? true))
    );
  });
  const preferred =
    group?.defaultPreset ??
    (region === R.EU_866
      ? P.LITE_FAST
      : region === R.EU_N_868 || hamUhf.includes(region)
        ? P.NARROW_SLOW
        : presets[0]);
  const local = presets.filter((p) => presetRegion(region, p) === region);
  return {
    presets,
    defaultPreset: preferred !== undefined && local.includes(preferred) ? preferred : local[0],
    licensedOnly: group?.licensedOnly ?? (ham2m.includes(region) || hamUhf.includes(region)),
    regions: Object.fromEntries(
      Object.entries(R).filter(
        ([, code]) =>
          typeof code === "number" &&
          (code === region ||
            code === R.UNSET ||
            !!groupFor(code) ||
            (code !== R.EU_874 && code !== R.EU_917 && profile(code, version, modern).length > 0)),
      ),
    ),
  };
}
