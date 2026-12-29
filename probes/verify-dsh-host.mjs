// Run against the installed DSH with a disposable profile and no account credentials.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "connect-host-"));
const env = { ...process.env, DSH_HOME: home };
for (const key of Object.keys(env)) {
  if (/^(WORKBUDDY|QODER|TRAE|DOUBAO)/.test(key)) delete env[key];
}
const read = file => JSON.parse(readFileSync(file, "utf8"));
const cli = (...args) => execFileSync("dsh", args, { env, encoding: "utf8", timeout: 20000 });
let child;
try {
  console.log("DSH", cli("--version").trim());
  cli("web", "--dump-config");
  const profile = join(home, "profiles/web");
  const manifest = join(profile, "package.json");
  const config = read(manifest);
  const pkg = read(join(root, "package.json"));
  config.dependencies[pkg.name] = pkg.version;
  config.dsh.profile.bundles.push(pkg.name);
  writeFileSync(manifest, JSON.stringify(config));
  for (const file of ["package.json", "lib", "scripts", "cordis.patch.yml"]) {
    cpSync(join(root, file), join(profile, "node_modules", pkg.name, file), { recursive: true });
  }
  const isolation = process.argv.includes("--isolation");
  if (isolation) {
    const file = join(profile, "node_modules", pkg.name, "lib/providers/workbuddy/index.js");
    writeFileSync(file, 'throw new Error("simulated missing host API");');
  }
  assert(cli("web", "--dump-config").includes(pkg.name), "DSH skipped the plugin bundle");
  child = spawn("dsh", ["web", "--no-open", "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("DSH startup timeout")), 25000);
    const fail = () => { clearTimeout(timer); reject(new Error("DSH exited during startup")); };
    child.once("error", fail);
    child.once("exit", fail);
    let log = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => {
      log = (log + chunk).slice(-4096);
      const match = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+)\//);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  for (const route of ["workbuddy-connect/1", "trae-connect", "qoder-connect", "doubao-connect"]) {
    const response = await fetch(origin + "/plugins/dsh-" + route + "/status", { signal: AbortSignal.timeout(8000) });
    if (isolation && route.startsWith("workbuddy-")) {
      assert.notEqual(response.status, 200, "Fault injection failed");
      console.log(route, "isolated");
      continue;
    }
    assert.equal(response.status, 200, route);
    assert.equal((await response.json()).status, "signed-out", route);
    console.log(route, "OK");
  }
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    const exited = once(child, "exit");
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
    await exited;
    clearTimeout(timer);
  }
  rmSync(home, { recursive: true, force: true });
}
