// Poll as the owner; stable message IDs let the hub acknowledge each event without a second queue or local cursor.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");
const identifier = (value: unknown, prefix: string): value is string =>
  typeof value === "string" && value.startsWith(prefix) && /^[A-Za-z0-9_-]{1,90}$/.test(value);
class AuthorizationError extends Error {}
class CollectionError extends Error {}

function lark(args: string[]) {
  const run = spawnSync("lark-cli", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  let response: unknown;
  try {
    response = JSON.parse(run.status === 0 ? run.stdout : run.stderr);
  } catch {
    throw new CollectionError("飞书 CLI 未返回有效结果，请在接单电脑检查安装和连接");
  }
  if (!object(response)) throw new CollectionError("飞书 CLI 返回格式不正确");
  if (object(response.error) && ["authentication", "authorization"].includes(String(response.error.type)))
    throw new AuthorizationError();
  if (run.status !== 0 || response.ok === false || response.error)
    throw new CollectionError("飞书读取失败，请在接单电脑检查 CLI");
  return response;
}

type JsonObject = Record<string, unknown>;
function readObject(file: string): JsonObject {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!object(value)) throw new CollectionError("JSON 内容需要是对象");
    return value;
  } catch {
    throw new CollectionError("无法读取本地 JSON 文件，请检查路径和格式");
  }
}

function configuration(file: string) {
  const input = readObject(file);
  if (
    !object(input) ||
    !identifier(input.owner, "ou_") ||
    !strings(input.chats) ||
    !input.chats.length ||
    !input.chats.every((id) => identifier(id, "oc_")) ||
    !strings(input.senders) ||
    !input.senders.every((id) => identifier(id, "ou_")) ||
    typeof input.startAt !== "string" ||
    !/(Z|[+-]\d\d:\d\d)$/.test(input.startAt) ||
    !Number.isFinite(Date.parse(input.startAt)) ||
    typeof input.hubUrl !== "string" ||
    typeof input.keyFile !== "string" ||
    !input.keyFile
  )
    throw new CollectionError("请在 mentions.json 指定本人、群范围、发送人范围、起始时间、中台地址和来源密钥文件");
  let url: URL;
  try {
    url = new URL(input.hubUrl);
  } catch {
    throw new CollectionError("中台地址格式不正确");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw new CollectionError("中台地址只支持 HTTPS 或本机 HTTP，不能带路径和凭据");
  return {
    owner: input.owner,
    chats: input.chats,
    senders: input.senders,
    startAt: input.startAt,
    hubUrl: url.origin,
    keyFile: resolve(dirname(file), input.keyFile),
  };
}

function message(value: unknown) {
  if (
    !object(value) ||
    !identifier(value.message_id, "om_") ||
    !identifier(value.chat_id, "oc_") ||
    !object(value.sender) ||
    typeof value.sender.id !== "string" ||
    typeof value.content !== "string" ||
    typeof value.msg_type !== "string" ||
    typeof value.create_time !== "string" ||
    !Array.isArray(value.mentions)
  )
    throw new CollectionError("飞书消息格式不完整，请核对 CLI 的消息搜索输出");
  const mentions = value.mentions.map((mention: unknown) => {
    if (!object(mention) || typeof mention.id !== "string")
      throw new CollectionError("飞书没有返回可核对的被提及人编号");
    return mention.id;
  });
  const at = /^\d+$/.test(value.create_time) ? Number(value.create_time) : Date.parse(value.create_time);
  if (!Number.isFinite(at)) throw new CollectionError("飞书消息时间无效");
  return {
    message_id: value.message_id,
    chat_id: value.chat_id,
    sender: value.sender.id,
    senderType: value.sender.sender_type,
    content: value.content,
    msg_type: value.msg_type,
    create_time: value.create_time,
    at,
    mentions,
    deleted: value.deleted === true,
    thread_id: typeof value.thread_id === "string" && identifier(value.thread_id, "omt_") ? value.thread_id : "",
  };
}

function lookupParent(messageId: string) {
  const raw = lark([
    "api",
    "GET",
    "/open-apis/im/v1/messages/mget",
    "--params",
    JSON.stringify({ message_ids: [messageId] }),
    "--as",
    "user",
    "--format",
    "json",
  ]);
  const items = object(raw.data) ? raw.data.items : undefined;
  if (
    raw.code !== 0 ||
    !Array.isArray(items) ||
    items.length !== 1 ||
    !object(items[0]) ||
    items[0].message_id !== messageId
  )
    throw new CollectionError("飞书没有返回可核对的原始消息，不能确认回复关系");
  const { parent_id: parent } = items[0];
  if (parent == null || parent === "") return "";
  if (!identifier(parent, "om_")) throw new CollectionError("飞书返回的父消息编号无效");
  return parent;
}

const blockedTitle = "请恢复飞书提及读取";
const context: unknown = process.env.AGENT_AUTOLOOP_CONTEXT
  ? readObject(process.env.AGENT_AUTOLOOP_CONTEXT)
  : { answers: [], open: [] };
if (!object(context) || !Array.isArray(context.answers) || !Array.isArray(context.open))
  throw new CollectionError("本轮资料格式不正确");
const resumed = context.answers.some(
  (answer: unknown) => object(answer) && answer.title === blockedTitle && answer.choice === 0,
);
if (
  (context.answers.length && !resumed) ||
  (!resumed && context.open.some((card: unknown) => object(card) && card.title === blockedTitle))
) {
  console.log("没事可做：等待本人恢复飞书提及读取");
} else {
  try {
    const file = resolve(process.argv[2] ?? "mentions.json");
    const config = configuration(file);
    const auth = lark(["auth", "status"]);
    const legacyUser = object(auth.identities) && object(auth.identities.user) ? auth.identities.user : null;
    const matchesLegacyUser = legacyUser?.openId === config.owner;
    const matchesCurrentUser = auth.identity === "user" && auth.userOpenId === config.owner;
    if (!matchesLegacyUser && !matchesCurrentUser) throw new AuthorizationError();
    const key = readFileSync(config.keyFile, "utf8").trim();
    if (!key || /\s/.test(key)) throw new CollectionError("来源密钥文件为空或格式不正确");
    const folder = join(dirname(file), "messages");
    const scope = createHash("sha256").update(JSON.stringify(config)).digest("hex");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    // ponytail: rescan since activation; large inboxes need an acknowledged cursor, never one advanced before acceptance.
    const until = Date.now();
    let count = 0;
    let unrouted = false;
    let unverified = false;
    for (const chat of config.chats) {
      let page = "";
      const pages = new Set<string>();
      const found: ReturnType<typeof message>[] = [];
      do {
        const result = lark([
          "im",
          "+messages-search",
          "--query",
          "",
          "--is-at-me",
          "--chat-id",
          chat,
          "--sender-type",
          "user",
          "--start",
          new Date(config.startAt).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
          "--end",
          new Date(until).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
          "--page-size",
          "50",
          "--format",
          "json",
          "--as",
          "user",
          ...(config.senders.length ? ["--sender", config.senders.join(",")] : []),
          ...(page ? ["--page-token", page] : []),
        ]);
        if (result.identity !== "user") throw new CollectionError("飞书读取没有使用本人身份");
        const data = result.data;
        const items = object(data) ? (data.messages ?? data.items) : undefined;
        if (!object(data) || !Array.isArray(items) || typeof data.has_more !== "boolean")
          throw new CollectionError("飞书没有返回完整分页信息，不能当作没有提及");
        if (data.has_more && (typeof data.page_token !== "string" || !data.page_token || pages.has(data.page_token)))
          throw new CollectionError("飞书分页标记无效，尚未读完全部提及");
        for (const item of items) {
          if (object(item) && item.deleted === true) continue;
          const entry = message(item);
          if (
            entry.deleted ||
            entry.chat_id !== chat ||
            !entry.mentions.includes(config.owner) ||
            (entry.senderType !== undefined && entry.senderType !== "user") ||
            (config.senders.length && !config.senders.includes(entry.sender)) ||
            entry.at < Date.parse(config.startAt) ||
            entry.at > until
          )
            continue;
          found.push(entry);
        }
        page = data.has_more && typeof data.page_token === "string" ? data.page_token : "";
        if (page) pages.add(page);
      } while (page);
      const parents = new Map<string, string>();
      for (const entry of found) {
        if (existsSync(join(folder, `${entry.message_id}.json`))) continue;
        try {
          parents.set(entry.message_id, lookupParent(entry.message_id));
        } catch (error) {
          if (error instanceof AuthorizationError) throw error;
          unverified = true;
        }
      }
      const pending = new Set(found.map((entry) => entry.message_id));
      const unavailable = new Set<string>();
      while (found.length) {
        const ready = found.findIndex((entry) => !pending.has(parents.get(entry.message_id) ?? ""));
        if (ready < 0) {
          unverified = true;
          break;
        }
        const [entry] = found.splice(ready, 1);
        pending.delete(entry.message_id);
        const parent = parents.get(entry.message_id);
        const snapshot = join(folder, `${entry.message_id}.json`);
        const hadSnapshot = existsSync(snapshot);
        if (!hadSnapshot && (parent === undefined || unavailable.has(parent))) {
          unavailable.add(entry.message_id);
          continue;
        }
        let subject = entry.message_id;
        if (typeof parent === "string" && identifier(parent, "om_")) {
          const association = join(folder, `${parent}.accepted.json`);
          if (existsSync(association)) {
            const accepted = readObject(association);
            if (accepted.scope === scope && accepted.chat === chat && identifier(accepted.subject, "om_"))
              subject = accepted.subject;
          }
        }
        // Preserve the first observation so queued work never silently reads a later edit as its original input.
        if (!hadSnapshot) {
          writeFileSync(`${snapshot}.tmp`, JSON.stringify({ owner: config.owner, ...entry, subject, scope }, null, 2), {
            mode: 0o600,
          });
          renameSync(`${snapshot}.tmp`, snapshot);
        }
        const saved = readObject(snapshot);
        if (saved.scope === scope && identifier(saved.subject, "om_")) subject = saved.subject;
        else if (saved.scope === undefined) subject = entry.message_id;
        else throw new CollectionError("消息快照属于不同采集范围，请检查配置");
        const response = await fetch(`${config.hubUrl}/v1/events`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({
            id: entry.message_id,
            type: "mention.received",
            subject,
            summary: "收到一条提及本人的飞书消息",
            detail: JSON.stringify({ messageId: entry.message_id, chatId: chat }),
          }),
        });
        if (!response.ok)
          throw new CollectionError("提及未得到中台确认，请检查来源密钥、中台连接和规则；下轮会重新读取");
        const ack: unknown = await response.json();
        if (
          !object(ack) ||
          !Number.isSafeInteger(ack.event) ||
          typeof ack.duplicate !== "boolean" ||
          !strings(ack.routed)
        )
          throw new CollectionError("中台没有返回有效的事件确认，下轮会重新读取");
        if (!ack.routed.length) {
          unrouted = true;
          continue;
        }
        if (ack.duplicate && !hadSnapshot) {
          writeFileSync(`${snapshot}.tmp`, JSON.stringify({ ...saved, unverified: true }, null, 2), { mode: 0o600 });
          renameSync(`${snapshot}.tmp`, snapshot);
        }
        if ((!ack.duplicate || hadSnapshot) && saved.unverified !== true) {
          const accepted = join(folder, `${entry.message_id}.accepted.json`);
          writeFileSync(`${accepted}.tmp`, JSON.stringify({ scope, chat, subject }), { mode: 0o600 });
          renameSync(`${accepted}.tmp`, accepted);
        }
        if (!ack.duplicate) count++;
      }
    }
    if (unrouted) throw new CollectionError("有提及已记录但没有匹配规则，请人工处理未派发事件");
    if (unverified) throw new CollectionError("有飞书消息暂时无法核对回复关系，下轮会重新读取");
    console.log(count ? `已收录 ${count} 条新的飞书提及` : "没事可做：没有新的飞书提及");
  } catch (error) {
    if (!(error instanceof AuthorizationError)) {
      console.log(
        `没跑成：${error instanceof CollectionError ? error.message : "飞书提及采集未完成，请在接单电脑检查配置、CLI 和中台连接"}`,
      );
      process.exitCode = 1;
    } else {
      console.log(
        `待你处理：请恢复本人飞书读取\n\n\`\`\`agent-autoloop\n${JSON.stringify({
          ask: [
            {
              key: "feishu-mentions-access",
              title: blockedTitle,
              text: "请在接单电脑恢复配置中本人的飞书登录和消息读取权限，再选择继续。不会改用其他账号或机器人读取。",
              options: ["已恢复，继续读取", "本轮跳过，下次再查"],
              recommend: 0,
              about: "恢复后按原配置重新采集起始时间以来的提及，中台按消息编号去重。",
            },
          ],
        })}\n\`\`\``,
      );
    }
  }
}
