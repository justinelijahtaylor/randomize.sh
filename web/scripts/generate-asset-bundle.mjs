// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultWebRoot = fileURLToPath(new URL("../", import.meta.url));

/** Build a deterministic, byte-preserving bundle from the existing game data. */
export function generateAssetBundle(webRoot = defaultWebRoot) {
  const publicDir = path.join(webRoot, "public");
  const files = {};

  function collect(relativeDir, extensions) {
    const entries = readdirSync(path.join(publicDir, relativeDir), { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        collect(name, extensions);
      } else if (entry.isFile() && extensions.includes(path.extname(entry.name))) {
        files[name] = readFileSync(path.join(publicDir, name)).toString("base64");
      }
    }
  }

  collect("config", [".ini", ".tbl", ".rncn"]);
  collect("patches", [".ips"]);

  const contents = JSON.stringify({ version: 1, files });
  const hash = createHash("sha256").update(contents).digest("hex");
  const filename = `data.${hash}.json`;
  const outputDir = path.join(publicDir, "randomizer-data");
  mkdirSync(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, filename);
  if (!existsSync(outputFile)) writeFileSync(outputFile, contents);

  // Compile just the URL into the worker; the manifest isn't fetched at runtime.
  const manifestDir = path.join(webRoot, "lib", "generated");
  mkdirSync(manifestDir, { recursive: true });
  const manifestFile = path.join(manifestDir, "asset-bundle.json");
  const url = `/randomizer-data/${filename}`;
  const manifest = JSON.stringify({ url }, null, 2) + "\n";
  if (!existsSync(manifestFile) || readFileSync(manifestFile, "utf8") !== manifest) {
    writeFileSync(manifestFile, manifest);
  }

  // Only remove obsolete outputs owned by this generator.
  for (const old of readdirSync(outputDir)) {
    if (/^data\.[a-f0-9]{64}\.json$/.test(old) && old !== filename) {
      unlinkSync(path.join(outputDir, old));
    }
  }

  return { url, fileCount: Object.keys(files).length, bytes: Buffer.byteLength(contents) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = generateAssetBundle();
  console.log(`Bundled ${result.fileCount} game data files (${result.bytes} bytes) into ${result.url}`);
}
