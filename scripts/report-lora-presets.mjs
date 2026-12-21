// Report fetched refs, not the (possibly dirty or deliberately pinned) mirror worktrees.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const local = (file) => readFileSync(root + "packages/protobufs/meshtastic/" + file, "utf8");
const mirror =
  (repo) =>
  (...args) => {
    try {
      return execFileSync("git", ["-C", root + "external-sources/" + repo, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  };

function entries(source, name) {
  // Enum metadata contains nested braces. Match the enum's closing indentation.
  const block = source.match(
    new RegExp("^([ \\t]*)enum " + name + "\\s*\\{([\\s\\S]*?)^\\1\\}", "m"),
  )?.[2];
  const pattern = block
    ? /^\s*([A-Z][A-Z_0-9]*)\s*=\s*(\d+)/gm
    : new RegExp("meshtastic_Config_LoRaConfig_" + name + "_([A-Z_0-9]+)\\s*=\\s*(\\d+)", "g");
  return new Map(Array.from((block ?? source).matchAll(pattern), ([, key, id]) => [key, id]));
}

const field = (source) =>
  source.match(
    /(?:LoRaRegionPresetMap region_presets\s*=|FromRadio_region_presets_tag)\s*(\d+)/,
  )?.[1];
const protocol = local("config.proto");
const mapTag = field(local("mesh.proto"));
const warnings = new Set();

function inspect(repo, ref) {
  const git = mirror(repo);
  const read = (file) => git("show", ref + ":" + file);
  const proto = repo === "meshtastic-protobufs";
  const config = read(
    proto ? "meshtastic/config.proto" : "src/mesh/generated/meshtastic/config.pb.h",
  );
  const mesh = read(proto ? "meshtastic/mesh.proto" : "src/mesh/generated/meshtastic/mesh.pb.h");
  const version = proto
    ? "proto"
    : Array.from(
        read("version.properties").matchAll(/(?:major|minor|build)\s*=\s*(\d+)/g),
        (m) => m[1],
      ).join(".");
  const changes = [];
  for (const name of ["ModemPreset", "RegionCode"]) {
    const current = entries(protocol, name);
    const upstream = entries(config, name);
    if (!upstream.size) changes.push(name + " unavailable");
    for (const [key, id] of upstream) {
      if (current.get(key) !== id) changes.push(key + "=" + id);
    }
    if (proto)
      for (const key of current.keys()) {
        if (!upstream.has(key)) changes.push(key + " removed");
      }
  }
  const tag = field(mesh);
  if (
    !mesh ||
    (tag && tag !== mapTag) ||
    ((proto || /^2\.(?:[89]|[1-9]\d+)\./.test(version)) && !tag)
  )
    changes.push("region_presets contract");
  const radio = proto ? "" : read("src/mesh/RadioInterface.cpp");
  const groups = Array.from(
    radio.matchAll(/PRESETS_(\w+)\[\]\s*=\s*\{([^}]+)\}/g),
    ([, group, list]) =>
      group + " = " + Array.from(list.matchAll(/PRESET\((\w+)\)/g), (m) => m[1]).join(", "),
  );
  if (tag && !proto && !groups.length) changes.push("region profiles unavailable");
  if (groups.length) {
    // Compare the actual allowed sets, independently of unchanged protobuf IDs.
    const expected = mirror("meshtastic-firmware")("show", "65961e2:src/mesh/RadioInterface.cpp");
    const profiles = (source) =>
      source
        .match(/PRESETS_\w+\[\]\s*=\s*\{[^}]+\}|^\s*RDEF\(\w+,[^\n]+/gm)
        ?.join("")
        .replace(/\s/g, "");
    if (!expected || profiles(expected) !== profiles(radio))
      changes.push("regional profiles changed");
  }
  const label = repo + " " + ref;
  if (changes.length) warnings.add(label + " · " + changes.join(", "));
  console.log(
    "| " +
      [
        label,
        version || "?",
        entries(config, "ModemPreset").size,
        tag || "—",
        changes.join(", ") || "OK",
      ].join(" | ") +
      " |",
  );
  return groups;
}

console.log("## LoRa firmware capabilities\n");
console.log(
  "| Fetched source | Version | Preset IDs | region_presets | Review |\n|---|---|---|---|---|",
);
inspect("meshtastic-protobufs", "origin/master");
const firmware = "meshtastic-firmware";
const git = mirror(firmware);
const release = git("tag", "--list", "v2.*", "--sort=-version:refname")
  .split("\n")
  .find((t) => /^v2\.\d+\.\d+\.[0-9a-f]+$/.test(t));
const groups = [];
for (const ref of ["origin/master", release, "origin/develop"].filter(Boolean)) {
  groups.push(...inspect(firmware, ref));
}
const darkmesh = "darkmesh-firmware";
const latest = mirror(darkmesh)(
  "for-each-ref",
  "--format=%(refname:short)",
  "--sort=-version:refname",
  "refs/remotes/origin/",
)
  .split("\n")
  .find((ref) => /^origin\/\d+\.\d+\.\d+-(?:darkmesh|ghost)$/.test(ref));
for (const ref of new Set(["origin/2.7.15-ghost", "origin/2.7.21-ghost", latest].filter(Boolean)))
  inspect(darkmesh, ref);
console.log(
  "\nPreset ID counts include deprecated entries. The connected radio supplies the active list.\n",
);
for (const group of new Set(groups)) console.log("- " + group);
for (const warning of warnings)
  console.error((process.env.GITHUB_ACTIONS ? "::warning::" : "[LoRa] ") + warning);
