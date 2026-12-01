// Service-side adapter for the same versioned catalog used by native mods.
// Instantiate once per Hub; later Feature routes supply a verified owner scope.
import { FeatureCatalog } from "../core/feature-catalog.js";
import type { Hub } from "./hub.ts";
import { exec } from "./model.ts";

export function featureCatalog(hub: Hub) {
  return new FeatureCatalog((argv: string[], on: string | null) => exec(hub, argv, on, 30));
}


import { featureTaskBinding } from "../core/task-owner.js";
import { featureScope } from "../core/feature-catalog.js";
import type { RemoteFeatureLaunch } from "../core/feature-launch.js";

/** Stage 4 must call this at its verified route boundary, not use a cached
 * catalog row, bare Feature ID or terminal label as live task scope. No start. */
export async function verifiedFeatureTaskScope(controller: RemoteFeatureLaunch, target: any, id: string, request: string) {
  const scope = featureScope(target);
  const capability = await controller.call(scope,"capabilities",{});
  if (capability.nativeTasks!==1) throw new Error("The owner does not support scoped Feature tasks.");
  const live = await controller.verifiedOwner(scope, id, request, null, true);
  return { kind: "feature" as const, machine: scope.machine, space: scope.space, feature: live.record.id,
    featureOwner: featureTaskBinding(scope, live.record), address: live.address, folder: live.record.folder };
}
