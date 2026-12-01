import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { generateAssetBundle } from "../scripts/generate-asset-bundle.mjs";

const webRoot = fileURLToPath(new URL("../", import.meta.url));

function fixture(t, realData = false) {
  const root = mkdtempSync(path.join(tmpdir(), "randomizer-bundle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ["config", "patches"]) {
    const destination = path.join(root, "public", folder);
    if (realData) cpSync(path.join(webRoot, "public", folder), destination, { recursive: true });
    else mkdirSync(destination, { recursive: true });
  }
  if (!realData) {
    writeFileSync(path.join(root, "public/config/example.tbl"), "hello\r\n世界\n");
    writeFileSync(path.join(root, "public/patches/example.ips"), Buffer.from([0, 128, 255, 10]));
  }
  return root;
}

// Execute the real TypeScript modules with only network and the generated URL
// substituted, so tests exercise the production decoder and virtual filesystem.
function loadModule(filename, imports = {}, globals = {}) {
  const source = readFileSync(path.join(webRoot, filename), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Uint8Array, atob,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
      return imports[name];
    },
    ...globals,
  }, { filename });
  return exports;
}

function worker(manifest, fetch) {
  const { vfs } = loadModule("shims/virtual-fs.ts");
  const { bootstrapConfigs } = loadModule("lib/bootstrap.ts", {
    "@/shims/virtual-fs": { vfs },
    "./generated/asset-bundle.json": manifest,
  }, { fetch });
  return { vfs, bootstrapConfigs };
}

test("all 90 production files survive packing and bootstrap byte-for-byte in one request", async (t) => {
  const root = fixture(t, true);
  const manifest = generateAssetBundle(root);
  const bundle = JSON.parse(readFileSync(path.join(root, "public", manifest.url), "utf8"));
  assert.equal(manifest.fileCount, 90);
  let requests = 0;
  const client = worker(manifest, async (url) => {
    assert.equal(url, manifest.url);
    requests++;
    return { ok: true, json: async () => bundle };
  });
  await Promise.all(Array.from({ length: 100 }, () => client.bootstrapConfigs()));
  await client.bootstrapConfigs();
  assert.equal(requests, 1);
  assert.equal(client.vfs.list().length, 90);
  for (const name of Object.keys(bundle.files)) {
    const expected = readFileSync(path.join(root, "public", name));
    assert.deepEqual(Buffer.from(client.vfs.read(`/ts-src/${name}`)), expected, name);
    // Preserve the suffix lookups used by the randomizer's ROM handlers.
    assert.deepEqual(Buffer.from(client.vfs.read(`/some/bundler/path/${name}`)), expected, name);
  }
});

test("unchanged inputs retain their URL; changed bytes or file sets invalidate the cache", (t) => {
  const root = fixture(t);
  const first = generateAssetBundle(root);
  assert.equal(generateAssetBundle(root).url, first.url);
  const contents = readFileSync(path.join(root, "public", first.url));
  assert.ok(first.url.includes(createHash("sha256").update(contents).digest("hex")));
  writeFileSync(path.join(root, "public/patches/example.ips"), Buffer.from([1, 128, 255, 10]));
  const changed = generateAssetBundle(root);
  assert.notEqual(changed.url, first.url);
  writeFileSync(path.join(root, "public/config/added.ini"), "[New]\n");
  const added = generateAssetBundle(root);
  assert.notEqual(added.url, changed.url);
  assert.equal(added.fileCount, 3);
  assert.deepEqual(readdirSync(path.join(root, "public/randomizer-data")), [path.basename(added.url)]);
  const compiled = JSON.parse(readFileSync(path.join(root, "lib/generated/asset-bundle.json"), "utf8"));
  assert.equal(compiled.url, added.url);
});

test("failed downloads report the error without a request storm or partial registration", async () => {
  let requests = 0;
  const client = worker({ url: "/randomizer-data/unavailable.json" }, async () => {
    requests++;
    return { ok: false, status: 503 };
  });
  await Promise.all(Array.from({ length: 5 }, () =>
    assert.rejects(client.bootstrapConfigs(), /Failed to fetch randomizer data: 503/),
  ));
  assert.equal(requests, 1);
  assert.equal(client.vfs.list().length, 0);
});

test("unsupported bundles fail before registering game data", async () => {
  const client = worker({ url: "/randomizer-data/unsupported.json" }, async () => ({
    ok: true, json: async () => ({ version: 2, files: {} }),
  }));
  await assert.rejects(client.bootstrapConfigs(), /Unsupported randomizer data bundle version/);
  assert.equal(client.vfs.list().length, 0);
});
