# Upstream Policy

`DMDash` tracks five upstream repositories, but they do not all play the same role.

## Roles

- `upstream-web`
  - Source: `https://github.com/meshtastic/web.git`
  - Role: technical base of the dashboard
  - Allowed action: fetch, diff, merge, or rebase into the main code tree after review
- `upstream-protobufs`
  - Source: `https://github.com/meshtastic/protobufs.git`
  - Role: protocol contract and compatibility guardrail
  - Allowed action: inspect, compare, validate schema compatibility
- `upstream-firmware`
  - The Meshtastic firmware defines LoRa preset groups, region plans and hardware support.
  - Compare the release tags and the development branch before changing fallback profiles.
- `upstream-darkmesh-android`
  - Source: `https://github.com/emp3r0r7/DarkMesh.git`
  - Role: feature and UX reference
  - Allowed action: inspect, port behavior intentionally into the web layer
- `upstream-darkmesh-firmware`
  - Source: `https://github.com/emp3r0r7/DarkMesh-Firmware.git`
  - Role: firmware behavior reference
  - Allowed action: inspect runtime behavior and protobuf alignment

## Golden Rules

- Only `upstream-web` is a code-merge source for the dashboard tree.
- `upstream-protobufs` is not merged directly into the dashboard UI layer; it is used to detect protocol drift.
- `upstream-darkmesh-android` and `upstream-darkmesh-firmware` are reference upstreams, not direct merge sources.
- `external-sources/` stays outside git tracking for `DMDash` and is only used for inspection, comparison, and local syncing.
- System Sync does not acquire or convert hardware pictures.
- Pictures Sync owns hardware image discovery, coverage reporting, producer research, conversion, and `DeviceImage` updates.

## Local Commands

- Refresh upstream remotes and local mirrors:

```bash
pnpm sync:upstreams
```

- Run System Sync:

```bash
pnpm sync:system
```

- Run Pictures Sync:

```bash
pnpm sync:pictures
```

- Refresh upstream remotes and fast-forward the local mirrors when they are clean:

```bash
pnpm sync:upstreams:update
```

- Regenerate the compatibility snapshot:

```bash
pnpm report:compatibility
```

## GitHub Automation

- `Upstream Compatibility Watch` runs on a schedule and on manual dispatch.
- The workflow refreshes the configured upstream mirrors, regenerates `docs/compatibility-report.md`, uploads the report as an artifact, and fails when drift is detected.
- This automation is a visibility tool, not an auto-merge mechanism. Any upstream sync into the dashboard tree still requires human review.

## Suggested Review Flow

1. Run `pnpm sync:upstreams`.
2. Regenerate `docs/compatibility-report.md`.
3. Run `pnpm sync:pictures` when hardware image coverage is part of the review.
4. If `upstream-web` changed, review the delta first because it is the codebase base.
5. If DarkMesh Android or firmware changed, port only the intended behavior into the DarkMesh layer.
6. If protobuf compatibility changes, block feature merges until `docs/compatibility-matrix.md` has been updated.

## LoRa capabilities

`pnpm sync:upstreams` reads the fetched Meshtastic protobufs, firmware release and branch refs, and DarkMesh firmware branches. `pnpm sync:system` also includes the results in the compatibility report. Run `node scripts/report-lora-presets.mjs` to repeat the check offline with existing mirrors.

Review warnings for new or reassigned IDs, changes to `FromRadio.region_presets` and differences from the regional profiles in Meshtastic 2.8.3 (`65961e2`). Check the firmware's `RadioInterface.cpp`, `MeshRadio.h` and `DisplayFormatters.cpp` before updating the local protobufs, fallback rules in `loraPresets.ts` and slot calculations in `loraConfig.ts`. Move the comparison baseline after testing the new profiles.

Discovery and LoRa settings share the same local radio map. When the firmware omits the map, the dashboard uses the reported version and region. Remote settings use the target node's own firmware metadata. An enum declaration alone cannot enable a new mode. Test the original region, slot and TX state after a scan across EU_868, EU_866 and EU_N_868 and after an interrupted scan.
