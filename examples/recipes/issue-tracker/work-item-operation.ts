import { setTimeout as delay } from "node:timers/promises";
import { executeWorkItemOperation, type TrustedPushConfig, type WorkItemPushRequest } from "./push-task-branch.ts";

export type WorkItemReleaseRequest = { kind: "release"; itemId: string; commit: string };
export type ReleaseStage = "push" | "build" | "deploy";
export type ReleaseProgress = { itemId: string; commit: string; stage: ReleaseStage };
export type TrustedReleaseConfig = TrustedPushConfig & {
  prismUrl: string;
  jenkinsUrl: string;
  jenkinsJob: string;
  jenkinsAuth?: { username: string; token: string };
  prismToken: string;
  testUrlTemplate: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
};
export type ReleaseResult =
  | {
      itemId: string;
      commit: string;
      status: "released";
      project: string;
      buildNo: number;
      environment: string;
      url: string;
    }
  | { itemId: string; commit: string; status: "failed"; stage: ReleaseStage; reason: string };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("平台返回的数据格式无效");
  return Object.fromEntries(Object.entries(value));
}
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function endpoint(raw: string): URL {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
  )
    throw new Error("平台地址无效");
  return url;
}
function revision(value: unknown, commit: string): boolean {
  const build = object(value);
  return (
    Array.isArray(build.actions) &&
    build.actions.some((action: unknown) => {
      if (
        !action ||
        typeof action !== "object" ||
        !("lastBuiltRevision" in action) ||
        !action.lastBuiltRevision ||
        typeof action.lastBuiltRevision !== "object"
      )
        return false;
      return "SHA1" in action.lastBuiltRevision && action.lastBuiltRevision.SHA1 === commit;
    })
  );
}

export async function executeLocalWorkItemOperation(
  request: WorkItemPushRequest | WorkItemReleaseRequest,
  trusted: TrustedPushConfig | TrustedReleaseConfig,
  onProgress: (progress: ReleaseProgress) => void = () => {},
): Promise<ReturnType<typeof executeWorkItemOperation> | ReleaseResult> {
  if (request.kind === "push") return executeWorkItemOperation(request, trusted);
  const identity = { itemId: request.itemId, commit: request.commit };
  let stage: ReleaseStage = "push";
  try {
    if (request.kind !== "release") throw new Error("操作类型无效");
    onProgress({ ...identity, stage });
    const pushed = executeWorkItemOperation({ ...request, kind: "push" }, trusted);
    if (pushed.status === "failed") throw new Error(pushed.reason);
    stage = "build";
    onProgress({ ...identity, stage });
    if (
      !("prismUrl" in trusted) ||
      !trusted.prismUrl ||
      !trusted.jenkinsUrl ||
      !trusted.prismToken ||
      !trusted.jenkinsJob ||
      !trusted.testUrlTemplate
    )
      throw new Error("未配置构建或部署平台");
    const prism = endpoint(trusted.prismUrl),
      jenkins = endpoint(trusted.jenkinsUrl);
    if (!/^[A-Za-z0-9_.-]+$/.test(trusted.jenkinsJob)) throw new Error("Jenkins 任务配置无效");
    if (
      trusted.jenkinsAuth &&
      (!trusted.jenkinsAuth.username || trusted.jenkinsAuth.username.includes(":") || !trusted.jenkinsAuth.token)
    )
      throw new Error("Jenkins 凭据配置无效");
    const jenkinsHeaders = trusted.jenkinsAuth
      ? {
          Authorization: `Basic ${Buffer.from(`${trusted.jenkinsAuth.username}:${trusted.jenkinsAuth.token}`).toString("base64")}`,
        }
      : undefined;
    const template = trusted.testUrlTemplate;
    if (!template.includes("{env}") || template.indexOf("{env}") !== template.lastIndexOf("{env}"))
      throw new Error("试用入口配置无效");
    endpoint(template.replace("{env}", "001"));
    const branch = pushed.target.branch.replace(/^refs\/heads\//, "");
    const timeout = trusted.timeoutMs ?? 600_000,
      interval = trusted.pollIntervalMs ?? 3_000;
    if (!Number.isFinite(timeout) || timeout <= 0 || !Number.isFinite(interval) || interval <= 0)
      throw new Error("等待时间配置无效");
    const deadline = Date.now() + timeout;
    const json = async (url: URL, init?: RequestInit): Promise<unknown> => {
      const response = await fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, deadline - Date.now()))),
      });
      if (!response.ok) throw new Error(`平台请求失败 (${response.status})`);
      return response.json();
    };
    const jobPath = `/job/${encodeURIComponent(trusted.jenkinsJob)}`;
    let buildNo: number | undefined;
    while (Date.now() < deadline) {
      const query = new URL("/api/histories/query", prism);
      query.search = new URLSearchParams({ project: pushed.target.project, branch, hash: request.commit }).toString();
      const histories = await json(query);
      if (!Array.isArray(histories)) throw new Error("构建记录格式无效");
      let pendingBuild = false;
      for (const entry of histories) {
        const history = object(entry);
        if (
          history.project !== pushed.target.project ||
          history.hash !== request.commit ||
          typeof history.branch !== "string" ||
          history.branch.replace(/^origin\//, "") !== branch ||
          history.status !== "success" ||
          !positive(history.buildNo)
        )
          throw new Error("无法确认构建版本归属");
        const number =
          history.jenkinsBuildNo === null || history.jenkinsBuildNo === 0 || history.jenkinsBuildNo === undefined
            ? history.buildNo
            : history.jenkinsBuildNo;
        if (!positive(number)) throw new Error("构建编号无效");
        const build = object(
          await json(new URL(`${jobPath}/${number}/api/json`, jenkins), { headers: jenkinsHeaders }),
        );
        if (build.number !== number) throw new Error("Jenkins 构建编号不一致");
        if (build.building !== true && build.building !== false) throw new Error("无法确认 Jenkins 构建是否结束");
        if (build.building === true) {
          pendingBuild = true;
          continue;
        }
        if (!revision(build, request.commit)) throw new Error("Jenkins 构建与提交不一致");
        if (build.result === "SUCCESS") {
          buildNo = history.buildNo;
          break;
        }
        if (build.result !== null) throw new Error("Jenkins 构建失败");
      }
      if (buildNo !== undefined) break;
      if (pendingBuild) {
        await delay(interval);
        continue;
      }
      const list = object(
        await json(
          new URL(`${jobPath}/api/json?tree=builds[number,result,building,actions[lastBuiltRevision[SHA1]]]`, jenkins),
          { headers: jenkinsHeaders },
        ),
      );
      if (!Array.isArray(list.builds)) throw new Error("Jenkins 构建列表无效");
      let latest: Record<string, unknown> | undefined;
      for (const entry of list.builds) {
        const build = object(entry);
        if (
          positive(build.number) &&
          revision(build, request.commit) &&
          (!latest || (positive(latest.number) && build.number > latest.number))
        )
          latest = build;
      }
      if (latest && latest.building === false && latest.result !== null && latest.result !== "SUCCESS")
        throw new Error("Jenkins 构建失败");
      await delay(interval);
    }
    if (buildNo === undefined) throw new Error("等待构建超时或无法确认版本");
    stage = "deploy";
    onProgress({ ...identity, stage });
    const headers = { "content-type": "application/json", "X-Auth-Token": trusted.prismToken };
    const deployment = { name: pushed.target.project, buildNo: String(buildNo), branch };
    const env = object(
      await json(new URL("/api/agent/envies", prism), {
        method: "POST",
        headers,
        body: JSON.stringify({ deployments: [deployment] }),
      }),
    );
    if (
      typeof env.id !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(env.id) ||
      typeof env.env !== "string" ||
      !/^[0-9]{3}$/.test(env.env)
    )
      throw new Error("测试环境编号无效");
    const id = env.id,
      code = env.env;
    const check = (value: Record<string, unknown>) => {
      if (value.id !== id || value.env !== code || !Array.isArray(value.deployments) || value.deployments.length !== 1)
        throw new Error("测试环境不匹配");
      const app = object(value.deployments[0]);
      if (app.name !== deployment.name || app.buildNo !== deployment.buildNo || app.branch !== branch)
        throw new Error("部署项目或版本不匹配");
      if ([4, 5, 6].includes(Number(value.state)) || [4, 5, 6].includes(Number(app.state)))
        throw new Error("测试环境部署失败");
      return value.state === 3 && app.state === 3;
    };
    check(env);
    const started = object(await json(new URL(`/api/agent/envies/${id}/deploy`, prism), { method: "POST", headers }));
    if (started.ok !== true) throw new Error("无法启动部署");
    while (Date.now() < deadline) {
      if (check(object(await json(new URL(`/api/agent/envies/${id}`, prism), { headers }))))
        return {
          ...identity,
          status: "released",
          project: pushed.target.project,
          buildNo,
          environment: code,
          url: template.replace("{env}", code),
        };
      await delay(interval);
    }
    throw new Error("等待部署超时");
  } catch (error) {
    return { ...identity, status: "failed", stage, reason: error instanceof Error ? error.message : "操作失败" };
  }
}
