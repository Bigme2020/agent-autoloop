import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

const path = process.argv[2];
const launch = JSON.parse(readFileSync(path, "utf8"));
const claim = openSync(`${path}.started`, "wx", 0o600);
closeSync(claim);
const input = openSync(launch.material, "r");
try {
  unlinkSync(launch.material);
  const result = spawnSync(launch.launcher, launch.args, {
    cwd: launch.cwd,
    stdio: ["inherit", "inherit", "inherit", input, "pipe"],
    encoding: "utf8",
    env: { PATH: process.env.PATH, SHELL: "/bin/sh", PI_MCP_CONFIG_MODE: "exclusive" },
    maxBuffer: 4 * 1024 * 1024,
  });
  writeFileSync(`${path}.tmp`, JSON.stringify({ status: result.status, transcript: result.output[4] }), {
    mode: 0o600,
    flag: "wx",
  });
  renameSync(`${path}.tmp`, `${path}.result`);
} finally {
  closeSync(input);
}
