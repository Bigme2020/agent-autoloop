import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { designEvidence } from "./design-evidence.ts";
import { scopedMaterials } from "./material-comparison.ts";

export function conflictGenerationAt(path: string) {
  const generation = existsSync(path) ? Number(readFileSync(path, "utf8")) : 0;
  if (!Number.isSafeInteger(generation) || generation < 0) throw new Error("Invalid conflict generation");
  return generation;
}

export function conflictEvidence(config: Parameters<typeof designEvidence>[0], itemId: string, materials: unknown) {
  const materialSnapshot = createHash("sha256").update(JSON.stringify(materials)).digest("hex");
  const design = Object.hasOwn(config.designReferences ?? {}, itemId) ? designEvidence(config, itemId) : undefined;
  const snapshot = createHash("sha256").update(JSON.stringify({ materialSnapshot, design })).digest("hex");
  return { snapshot, design };
}

export function conflictSnapshotForAgreement(
  config: Parameters<typeof designEvidence>[0],
  itemId: string,
  current: Parameters<typeof scopedMaterials>[0],
  baseline: Parameters<typeof scopedMaterials>[0] | undefined,
  agreement: { text: string; materialSnapshot?: string },
) {
  // Keep the original ruling digest and require the same design revision, even when child scope excludes a change.
  const materials =
    baseline &&
    agreement.materialSnapshot === createHash("sha256").update(JSON.stringify(baseline)).digest("hex") &&
    JSON.stringify(scopedMaterials(baseline, agreement.text)) ===
      JSON.stringify(scopedMaterials(current, agreement.text))
      ? baseline
      : current;
  return conflictEvidence(config, itemId, materials).snapshot;
}

export function conflictAgreementCurrent(
  itemId: string,
  stateDir: string,
  route: { conflictGeneration?: number },
  agreement: { rulings?: { comparison?: string }[]; rulingCheck?: string; rulingSnapshot?: string },
  snapshot: () => string,
) {
  const digest = createHash("sha256").update(itemId).digest("hex");
  return (
    (route.conflictGeneration ?? 0) === conflictGenerationAt(join(stateDir, `${digest}.conflict-generation`)) &&
    (!agreement.rulings?.length ||
      (!!agreement.rulingCheck &&
        agreement.rulings.every((ruling) => !!ruling.comparison) &&
        agreement.rulingSnapshot === snapshot()))
  );
}
