import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";

import {
  BACKUP_BASENAME,
  detectPackageManager,
  isCodexPatched,
  isPatchedFile,
  patchCodexPackage,
  restoreCodexPackage,
  resolveCodexPackageRoot,
} from "../lib/installer.js";

test("detectPackageManager prefers bun when npm user agent is bun", () => {
  assert.equal(
    detectPackageManager({ npm_config_user_agent: "bun/1.2.0" }),
    "bun",
  );
  assert.equal(detectPackageManager({}), "npm");
});

test("resolveCodexPackageRoot resolves package root from linked codex bin", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cmai-test-"));
  const packageRoot = path.join(tmpDir, "node_modules", "@openai", "codex");
  const binDir = path.join(packageRoot, "bin");
  const codexJs = path.join(binDir, "codex.js");
  const exposedBin = path.join(tmpDir, "bin", "codex");

  await mkdir(binDir, { recursive: true });
  await mkdir(path.dirname(exposedBin), { recursive: true });
  await writeFile(codexJs, "#!/usr/bin/env node\n", "utf8");
  await symlink(codexJs, exposedBin);

  const actual = await resolveCodexPackageRoot(exposedBin);
  const expected = await realpath(packageRoot);

  assert.equal(actual, expected);
});

test("patchCodexPackage creates a backup and copies the assets", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cmai-test-"));
  const packageRoot = path.join(tmpDir, "pkg");
  const binDir = path.join(packageRoot, "bin");
  const assetsDir = path.join(tmpDir, "assets");

  await mkdir(binDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  await writeFile(path.join(binDir, "codex.js"), "stock wrapper\n", "utf8");
  await chmod(path.join(binDir, "codex.js"), 0o755);
  await writeFile(
    path.join(assetsDir, "codex.js"),
    'import helper from "./autorotate.js";\nconsole.log(helper);\n',
    "utf8",
  );
  await writeFile(
    path.join(assetsDir, "autorotate.js"),
    "patched helper\n",
    "utf8",
  );

  await patchCodexPackage({ packageRoot, assetsDir });

  assert.equal(await isCodexPatched(packageRoot), true);
  assert.equal(
    await readFile(path.join(binDir, BACKUP_BASENAME), "utf8"),
    "stock wrapper\n",
  );
  assert.equal(
    await readFile(path.join(binDir, "autorotate.js"), "utf8"),
    "patched helper\n",
  );
});

test("isPatchedFile detects wrapper files that import autorotate", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cmai-test-"));
  const patchedFile = path.join(tmpDir, "patched.js");
  const stockFile = path.join(tmpDir, "stock.js");

  await writeFile(
    patchedFile,
    'import helper from "./autorotate.js";\n',
    "utf8",
  );
  await writeFile(stockFile, "console.log('stock');\n", "utf8");

  assert.equal(await isPatchedFile(patchedFile), true);
  assert.equal(await isPatchedFile(stockFile), false);
});

test("restoreCodexPackage restores the backup and removes autorotate", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cmai-test-"));
  const packageRoot = path.join(tmpDir, "pkg");
  const binDir = path.join(packageRoot, "bin");

  await mkdir(binDir, { recursive: true });
  await writeFile(path.join(binDir, "codex.js"), "patched wrapper\n", "utf8");
  await writeFile(
    path.join(binDir, BACKUP_BASENAME),
    "stock wrapper\n",
    "utf8",
  );
  await writeFile(
    path.join(binDir, "autorotate.js"),
    "patched helper\n",
    "utf8",
  );

  await restoreCodexPackage(packageRoot);

  assert.equal(
    await readFile(path.join(binDir, "codex.js"), "utf8"),
    "stock wrapper\n",
  );
  await assert.rejects(readFile(path.join(binDir, "autorotate.js"), "utf8"));
});
