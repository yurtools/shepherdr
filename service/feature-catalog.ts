// Service-side adapter for the same versioned catalog used by native mods.
// Instantiate once per Hub; later Feature routes supply a verified owner scope.
import { FeatureCatalog } from "../core/feature-catalog.js";
import type { Hub } from "./hub.ts";
import { exec } from "./model.ts";

export function featureCatalog(hub: Hub) {
  return new FeatureCatalog((argv: string[], on: string | null) => exec(hub, argv, on, 30));
}
