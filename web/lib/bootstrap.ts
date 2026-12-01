// SPDX-License-Identifier: GPL-3.0-or-later
// Part of "randomize.sh" (https://github.com/justinelijahtaylor/randomizer)
// A web fork of Universal Pokemon Randomizer ZX. Licensed under GPLv3-or-later.
// See LICENSE.txt for the full license text.

import { vfs } from "@/shims/virtual-fs";
import assetBundle from "./generated/asset-bundle.json";

interface AssetBundle {
  version: number;
  files: Record<string, string>;
}

let bootstrapPromise: Promise<void> | null = null;

/** Load all game data with one request, shared by init/detect/randomize. */
export function bootstrapConfigs(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = (async () => {
    // The content hash is compiled into the worker. No manifest request or
    // revalidation is needed while this version remains in the browser cache.
    const res = await fetch(assetBundle.url);
    if (!res.ok) {
      throw new Error(`Failed to fetch randomizer data: ${res.status}`);
    }
    const bundle: AssetBundle = await res.json();
    if (bundle.version !== 1) {
      throw new Error("Unsupported randomizer data bundle version");
    }
    for (const [name, base64] of Object.entries(bundle.files)) {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      vfs.register(`/ts-src/${name}`, bytes);
    }
  })();

  return bootstrapPromise;
}
