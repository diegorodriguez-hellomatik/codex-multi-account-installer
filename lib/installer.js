import { spawn } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";

export const BACKUP_BASENAME = "codex.js.codex-multi-account.bak";

export async function installPatch({ assetsDir, env = process.env } = {}) {
  const packageManager = detectPackageManager(env);
  await ensureCodexInstalled({ env, packageManager });
  const status = await readStatus({ env, packageManager });
  if (!status.installed) {
    throw new Error("Codex is still not installed after install attempt.");
  }

  await patchCodexPackage({
    packageRoot: status.packageRoot,
    assetsDir,
  });

  return readStatus({ env, packageManager });
}

export async function restorePatch({ env = process.env } = {}) {
  const packageManager = detectPackageManager(env);
  const status = await readStatus({ env, packageManager });
  if (!status.installed) {
    return status;
  }

  const backupPath = path.join(status.packageRoot, "bin", BACKUP_BASENAME);
  const canRestoreFromBackup =
    (await fileExists(backupPath)) && !(await isPatchedFile(backupPath));

  if (canRestoreFromBackup) {
    await restoreCodexPackage(status.packageRoot);
  } else {
    await reinstallOfficialCodex({ env, packageManager });
  }

  return readStatus({ env, packageManager });
}

export async function readStatus({
  env = process.env,
  packageManager = detectPackageManager(env),
} = {}) {
  const codexBin = await resolveCodexExecutable(env);
  if (!codexBin) {
    return {
      installed: false,
      packageManager,
      patched: false,
      backupPresent: false,
      codexBin: null,
      packageRoot: null,
      version: null,
    };
  }

  const packageRoot = await resolveCodexPackageRoot(codexBin);
  const [patched, backupPresent, version] = await Promise.all([
    isCodexPatched(packageRoot),
    fileExists(path.join(packageRoot, "bin", BACKUP_BASENAME)),
    readInstalledCodexVersion(packageRoot),
  ]);

  return {
    installed: true,
    packageManager,
    patched,
    backupPresent,
    codexBin,
    packageRoot,
    version,
  };
}

export async function patchCodexPackage({ packageRoot, assetsDir }) {
  const targetBinDir = path.join(packageRoot, "bin");
  const targetCodex = path.join(targetBinDir, "codex.js");
  const targetAutorotate = path.join(targetBinDir, "autorotate.js");
  const backupPath = path.join(targetBinDir, BACKUP_BASENAME);
  const sourceCodex = path.join(assetsDir, "codex.js");
  const sourceAutorotate = path.join(assetsDir, "autorotate.js");

  await mkdir(targetBinDir, { recursive: true });

  if (!(await fileExists(backupPath))) {
    await copyFile(targetCodex, backupPath);
  }

  const mode = await readFileMode(targetCodex);
  await copyFile(sourceCodex, targetCodex);
  await copyFile(sourceAutorotate, targetAutorotate);
  if (mode !== null) {
    await chmod(targetCodex, mode);
    await chmod(targetAutorotate, mode);
  }
}

export async function restoreCodexPackage(packageRoot) {
  const targetBinDir = path.join(packageRoot, "bin");
  const targetCodex = path.join(targetBinDir, "codex.js");
  const targetAutorotate = path.join(targetBinDir, "autorotate.js");
  const backupPath = path.join(targetBinDir, BACKUP_BASENAME);

  if (await fileExists(backupPath)) {
    await copyFile(backupPath, targetCodex);
  }

  if (await fileExists(targetAutorotate)) {
    await rm(targetAutorotate);
  }
}

export function detectPackageManager(env = process.env) {
  const userAgent = env.npm_config_user_agent || "";
  if (/\bbun\//.test(userAgent)) {
    return "bun";
  }
  if (env.npm_execpath?.includes("bun")) {
    return "bun";
  }
  return "npm";
}

export async function resolveCodexExecutable(env = process.env) {
  const candidates = env.PATH?.split(path.delimiter).filter(Boolean) ?? [];
  const binaryName = process.platform === "win32" ? "codex.cmd" : "codex";

  for (const candidateDir of candidates) {
    const candidatePath = path.join(candidateDir, binaryName);
    if (await fileExists(candidatePath)) {
      return candidatePath;
    }
  }

  return null;
}

export async function resolveCodexPackageRoot(codexBin) {
  const resolved = await realpath(codexBin);
  const packageRoot = path.resolve(resolved, "..", "..");
  if (path.basename(resolved) !== "codex.js") {
    throw new Error(`Unexpected Codex executable target: ${resolved}`);
  }
  return packageRoot;
}

export async function ensureCodexInstalled({
  env = process.env,
  packageManager = detectPackageManager(env),
} = {}) {
  if (await resolveCodexExecutable(env)) {
    return;
  }

  const command =
    packageManager === "bun"
      ? ["bun", "install", "-g", "@openai/codex@latest"]
      : ["npm", "install", "-g", "@openai/codex@latest"];

  await runCommand(command[0], command.slice(1), { env });
}

export async function isCodexPatched(packageRoot) {
  const codexJs = path.join(packageRoot, "bin", "codex.js");
  return isPatchedFile(codexJs);
}

export async function isPatchedFile(targetPath) {
  try {
    const raw = await readFile(targetPath, "utf8");
    return raw.includes('from "./autorotate.js"');
  } catch {
    return false;
  }
}

async function readInstalledCodexVersion(packageRoot) {
  try {
    const raw = await readFile(path.join(packageRoot, "package.json"), "utf8");
    return JSON.parse(raw).version ?? null;
  } catch {
    return null;
  }
}

async function runCommand(command, args, { env = process.env } = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      env,
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `${command} ${args.join(" ")} failed with exit code ${code}`,
          ),
        );
      }
    });
  });
}

async function reinstallOfficialCodex({
  env = process.env,
  packageManager = detectPackageManager(env),
} = {}) {
  if (packageManager === "bun") {
    await runCommand("bun", ["install", "-g", "@openai/codex@latest"], {
      env,
    });
    return;
  }

  await runCommand(
    "npm",
    ["install", "-g", "@openai/codex@latest", "--force"],
    { env },
  );
}

async function fileExists(targetPath) {
  try {
    await access(targetPath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readFileMode(targetPath) {
  try {
    const resolved = await stat(targetPath);
    return resolved.mode;
  } catch {
    return null;
  }
}
