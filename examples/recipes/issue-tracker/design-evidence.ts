import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";

type Evidence = { reference: string; revision: string };

export function designEvidence(
  config: { designReferences?: unknown; designVerifier?: unknown },
  itemId: string,
  env: NodeJS.ProcessEnv = { ...process.env, PATH: "/usr/bin:/bin" },
): Evidence {
  const references = config.designReferences;
  if (!references || typeof references !== "object" || Array.isArray(references))
    throw new Error("Missing design reference configuration");
  const reference = Object.entries(references).find(([id]) => id === itemId)?.[1];
  if (
    typeof reference !== "string" ||
    !reference ||
    Buffer.byteLength(reference) > 4096 ||
    /[\x00-\x1f\x7f]/.test(reference)
  )
    throw new Error("Missing design reference configuration");
  const command = config.designVerifier;
  if (
    !Array.isArray(command) ||
    !command.length ||
    command.some((arg) => typeof arg !== "string" || !arg || arg.includes("\0")) ||
    !isAbsolute(command[0])
  )
    throw new Error("Missing design verifier configuration");
  const result = spawnSync(command[0], [...command.slice(1), reference], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4096,
    cwd: "/",
    env,
  });
  const revision = result.stdout;
  if (
    result.error ||
    result.status !== 0 ||
    typeof revision !== "string" ||
    !revision ||
    Buffer.byteLength(revision) > 1024 ||
    /[\x00-\x1f\x7f]/.test(revision)
  )
    throw new Error("Design verification failed");
  return { reference, revision };
}

export function verifyDesign(
  config: { designReferences?: unknown; designVerifier?: unknown },
  itemId: string,
  evidence: unknown,
  env?: NodeJS.ProcessEnv,
): void {
  if (
    !evidence ||
    typeof evidence !== "object" ||
    !("reference" in evidence) ||
    !("revision" in evidence) ||
    typeof evidence.reference !== "string" ||
    typeof evidence.revision !== "string" ||
    !evidence.reference ||
    !evidence.revision ||
    Buffer.byteLength(evidence.reference) > 4096 ||
    Buffer.byteLength(evidence.revision) > 1024 ||
    /[\x00-\x1f\x7f]/.test(evidence.reference + evidence.revision)
  )
    throw new Error("Invalid design evidence");
  const current = designEvidence(config, itemId, env);
  if (current.reference !== evidence.reference || current.revision !== evidence.revision)
    throw new Error("Design changed");
}
