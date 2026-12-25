import { createHash } from "node:crypto";

export const availabilityTitle = "请核对工作项和访问权限";
export const pausedTitle = "需求对齐已暂停";
export const developmentPausedTitle = "开发已暂停";
export const pauseStage = (title: unknown) =>
  title === pausedTitle ? "alignment" : title === developmentPausedTitle ? "development" : undefined;
export const availabilityOptions = ["已恢复，继续", "稍后再说"];
export const verificationPrefix = "核对中断 · ";
export const verificationOptions = ["重新核对并继续", "稍后再说"];
export const recoveryOptions = (title: unknown) =>
  title === availabilityTitle
    ? availabilityOptions
    : typeof title === "string" && title.startsWith(verificationPrefix)
      ? verificationOptions
      : undefined;
export const pausedOptions = ["继续需求对齐", "保持暂停"];
export const developmentPausedOptions = ["继续开发", "保持暂停"];
export const continuationAbout = /^(issue-tracker-dispatch:[a-f0-9]{64})\nissue-continuation:([a-f0-9]{64})$/;

export const continuationScope = (
  reference: string,
  challenge?: string,
  stage?: "alignment" | "development",
  project?: string,
) =>
  createHash("sha256")
    .update(reference + (challenge ? `:${challenge}` : "") + (stage === "development" ? ":development" : ""))
    .update(project === undefined ? "" : `\n${JSON.stringify(project)}`)
    .digest("hex");
