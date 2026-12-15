import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { durableMarker, stopFencePath, stopFencePending, withStopFence } from "./stop-fence.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const tokenPattern = /^[a-f0-9]{64}$/;
export const resumeSubject = (id: string) =>
  id.length <= 100 && /^[A-Za-z0-9_.:/@#-]+$/.test(id) ? id : hash(`issue-tracker:${id}`);
export const resumeEventId = (id: string, challenge: string) => `resume:${hash(JSON.stringify([id, challenge]))}`;
export const validChallenge = (value: unknown): value is string =>
  typeof value === "string" && tokenPattern.test(value);
export const resumeGenerationPath = (state: string, id: string) => join(state, `${hash(id)}.resume-generation`);
export function resumeGeneration(state: string, id: string) {
  const path = resumeGenerationPath(state, id);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export function stoppedResume(state: string, id: string, reference?: string) {
  const path = stopFencePath(state, id);
  if (!existsSync(path)) return undefined;
  const contents = readFileSync(path, "utf8");
  const marker = JSON.parse(contents);
  if (marker.id !== id || stopFencePending(marker) || marker.attempt !== undefined) return undefined;
  const bindingPath = `${path}.resume`;
  if (existsSync(bindingPath)) {
    const binding = JSON.parse(readFileSync(bindingPath, "utf8"));
    if (
      binding.contents === contents &&
      validChallenge(binding.challenge) &&
      typeof binding.reference === "string" &&
      /^issue-tracker-dispatch:[a-f0-9]{64}$/.test(binding.reference)
    )
      return { contents, challenge: binding.challenge, reference: binding.reference };
  }
  if (!reference) return undefined;
  const binding = { contents, challenge: randomBytes(32).toString("hex"), reference };
  durableMarker(bindingPath, binding);
  return binding;
}

export function issueResumeChallenge(state: string, id: string, reference: string) {
  return withStopFence(state, id, () => stoppedResume(state, id, reference)?.challenge, true);
}
