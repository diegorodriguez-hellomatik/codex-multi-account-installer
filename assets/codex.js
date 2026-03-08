#!/usr/bin/env node
// Unified entry point for the Codex CLI.

import { spawn } from "node:child_process";
import { existsSync } from "fs";
import { createRequire } from "node:module";
import path from "path";
import { fileURLToPath } from "url";
import {
  bootstrapHome,
  buildRestartArgs,
  createChildEnv,
  extractRelevantEvent,
  findNextAvailableHome,
  findLatestRolloutFile,
  isAccountsInvocation,
  isInteractiveInvocation,
  listConfiguredAccounts,
  listEligibleHomes,
  parseAccountsInvocation,
  readAutorotateState,
  readNewEvents,
  removeAccount,
  resolveAutorotateConfig,
  resolveAccountTarget,
  selectBestHome,
  shouldRotateAfterTurn,
  updateHomeState,
} from "./autorotate.js";

// __dirname equivalent in ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const PLATFORM_PACKAGE_BY_TARGET = {
  "x86_64-unknown-linux-musl": "@openai/codex-linux-x64",
  "aarch64-unknown-linux-musl": "@openai/codex-linux-arm64",
  "x86_64-apple-darwin": "@openai/codex-darwin-x64",
  "aarch64-apple-darwin": "@openai/codex-darwin-arm64",
  "x86_64-pc-windows-msvc": "@openai/codex-win32-x64",
  "aarch64-pc-windows-msvc": "@openai/codex-win32-arm64",
};

const { platform, arch } = process;

let targetTriple = null;
switch (platform) {
  case "linux":
  case "android":
    switch (arch) {
      case "x64":
        targetTriple = "x86_64-unknown-linux-musl";
        break;
      case "arm64":
        targetTriple = "aarch64-unknown-linux-musl";
        break;
      default:
        break;
    }
    break;
  case "darwin":
    switch (arch) {
      case "x64":
        targetTriple = "x86_64-apple-darwin";
        break;
      case "arm64":
        targetTriple = "aarch64-apple-darwin";
        break;
      default:
        break;
    }
    break;
  case "win32":
    switch (arch) {
      case "x64":
        targetTriple = "x86_64-pc-windows-msvc";
        break;
      case "arm64":
        targetTriple = "aarch64-pc-windows-msvc";
        break;
      default:
        break;
    }
    break;
  default:
    break;
}

if (!targetTriple) {
  throw new Error(`Unsupported platform: ${platform} (${arch})`);
}

const platformPackage = PLATFORM_PACKAGE_BY_TARGET[targetTriple];
if (!platformPackage) {
  throw new Error(`Unsupported target triple: ${targetTriple}`);
}

const codexBinaryName = process.platform === "win32" ? "codex.exe" : "codex";
const localVendorRoot = path.join(__dirname, "..", "vendor");
const localBinaryPath = path.join(
  localVendorRoot,
  targetTriple,
  "codex",
  codexBinaryName,
);

let vendorRoot;
try {
  const packageJsonPath = require.resolve(`${platformPackage}/package.json`);
  vendorRoot = path.join(path.dirname(packageJsonPath), "vendor");
} catch {
  if (existsSync(localBinaryPath)) {
    vendorRoot = localVendorRoot;
  } else {
    const packageManager = detectPackageManager();
    const updateCommand =
      packageManager === "bun"
        ? "bun install -g @openai/codex@latest"
        : "npm install -g @openai/codex@latest";
    throw new Error(
      `Missing optional dependency ${platformPackage}. Reinstall Codex: ${updateCommand}`,
    );
  }
}

if (!vendorRoot) {
  const packageManager = detectPackageManager();
  const updateCommand =
    packageManager === "bun"
      ? "bun install -g @openai/codex@latest"
      : "npm install -g @openai/codex@latest";
  throw new Error(
    `Missing optional dependency ${platformPackage}. Reinstall Codex: ${updateCommand}`,
  );
}

const archRoot = path.join(vendorRoot, targetTriple);
const binaryPath = path.join(archRoot, "codex", codexBinaryName);

// Use an asynchronous spawn instead of spawnSync so that Node is able to
// respond to signals (e.g. Ctrl-C / SIGINT) while the native binary is
// executing. This allows us to forward those signals to the child process
// and guarantees that when either the child terminates or the parent
// receives a fatal signal, both processes exit in a predictable manner.

function getUpdatedPath(newDirs) {
  const pathSep = process.platform === "win32" ? ";" : ":";
  const existingPath = process.env.PATH || "";
  const updatedPath = [
    ...newDirs,
    ...existingPath.split(pathSep).filter(Boolean),
  ].join(pathSep);
  return updatedPath;
}

/**
 * Use heuristics to detect the package manager that was used to install Codex
 * in order to give the user a hint about how to update it.
 */
function detectPackageManager() {
  const userAgent = process.env.npm_config_user_agent || "";
  if (/\bbun\//.test(userAgent)) {
    return "bun";
  }

  const execPath = process.env.npm_execpath || "";
  if (execPath.includes("bun")) {
    return "bun";
  }

  if (
    __dirname.includes(".bun/install/global") ||
    __dirname.includes(".bun\\install\\global")
  ) {
    return "bun";
  }

  return userAgent ? "npm" : null;
}

const additionalDirs = [];
const pathDir = path.join(archRoot, "path");
if (existsSync(pathDir)) {
  additionalDirs.push(pathDir);
}
const updatedPath = getUpdatedPath(additionalDirs);

const env = { ...process.env, PATH: updatedPath };
const packageManagerEnvVar =
  detectPackageManager() === "bun"
    ? "CODEX_MANAGED_BY_BUN"
    : "CODEX_MANAGED_BY_NPM";
env[packageManagerEnvVar] = "1";

const args = process.argv.slice(2);
const autorotateConfig = resolveAutorotateConfig(env);

if (isAccountsInvocation(args)) {
  await handleAccountsCommand({
    binaryPath,
    args,
    env,
    config: autorotateConfig,
  });
} else if (
  env.CODEX_AUTOROTATE_CHILD === "1" ||
  !autorotateConfig.enabled ||
  !isInteractiveInvocation(args)
) {
  const childResult = await runChild(binaryPath, args, env);
  exitWithChildResult(childResult);
} else {
  const childResult = await runWithAutorotate({
    binaryPath,
    args,
    env,
    config: autorotateConfig,
  });
  exitWithChildResult(childResult);
}

async function handleAccountsCommand({ binaryPath, args, env, config }) {
  const parsed = parseAccountsInvocation(args);
  if (!parsed) {
    console.log("Usage:");
    console.log("  codex accounts add [login-flags]");
    console.log("  codex accounts list");
    console.log("  codex accounts remove <slot-number|home-path>");
    return;
  }

  const action = parsed.action;
  const forwardedRootArgs = parsed.leadingArgs.filter(
    (arg) => arg !== "--yolo",
  );

  if (action === "add") {
    const nextHome = await findNextAvailableHome(config.homes);
    if (!nextHome) {
      // eslint-disable-next-line no-console
      console.error("No free account slots are available.");
      process.exit(1);
    }

    await bootstrapHome(nextHome, config);
    const childResult = await runChild(
      binaryPath,
      ["login", ...forwardedRootArgs, ...parsed.trailingArgs],
      createChildEnv(env, nextHome),
    );
    exitWithChildResult(childResult);
    return;
  }

  if (action === "list") {
    const state = await readAutorotateState(config.stateFilePath);
    const accounts = await listConfiguredAccounts({
      homes: config.homes,
      state,
    });
    const selected = selectBestHome({
      homes: accounts.map((account) => account.home),
      state,
    })?.home;

    if (accounts.length === 0) {
      console.log("No accounts configured.");
      return;
    }

    for (const account of accounts) {
      const isSelected = account.home === selected ? "*" : " ";
      const slotLabel = account.slot ?? "?";
      const usage =
        account.primaryUsedPercent === null
          ? "usage=unknown"
          : `primary=${account.primaryUsedPercent}% secondary=${account.secondaryUsedPercent ?? "?"}%`;
      const identity = account.email || account.accountId || "unknown";
      const plan = account.planType ? ` plan=${account.planType}` : "";
      console.log(
        `${isSelected} [${slotLabel}] ${identity}${plan} ${usage} home=${account.home}`,
      );
    }
    return;
  }

  if (action === "remove") {
    const target = parsed.trailingArgs[0];
    const home = resolveAccountTarget(config.homes, target);
    if (!home) {
      // eslint-disable-next-line no-console
      console.error("Usage: codex accounts remove <slot-number|home-path>");
      process.exit(1);
    }

    await removeAccount(home, config.stateFilePath);
    console.log(`Removed account from ${home}`);
    return;
  }

  console.log("Usage:");
  console.log("  codex accounts add [login-flags]");
  console.log("  codex accounts list");
  console.log("  codex accounts remove <slot-number|home-path>");
}

async function runWithAutorotate({ binaryPath, args, env, config }) {
  const eligibleHomes = await listEligibleHomes(config.homes);
  if (eligibleHomes.length <= 1) {
    const fallbackHome = eligibleHomes[0] || env.CODEX_HOME;
    if (fallbackHome) {
      await bootstrapHome(fallbackHome, config);
    }
    return runChild(
      binaryPath,
      args,
      fallbackHome ? createChildEnv(env, fallbackHome) : env,
    );
  }

  for (const home of eligibleHomes) {
    await bootstrapHome(home, config);
  }

  let launchArgs = [...args];
  let rotations = 0;
  let activeHome =
    env.CODEX_HOME && eligibleHomes.includes(env.CODEX_HOME)
      ? env.CODEX_HOME
      : selectBestHome({
          homes: eligibleHomes,
          state: await readAutorotateState(config.stateFilePath),
        })?.home || eligibleHomes[0];

  while (true) {
    const childEnv = createChildEnv(env, activeHome);
    const child = spawn(binaryPath, launchArgs, {
      stdio: "inherit",
      env: childEnv,
    });

    let stoppingForRotation = false;
    const stopSignals = [];
    const stopWatcher = createWatcher({
      child,
      activeHome,
      homes: eligibleHomes,
      config,
      onRotationNeeded: () => {
        if (stoppingForRotation) {
          return;
        }
        stoppingForRotation = true;
        try {
          child.kill("SIGINT");
        } catch {
          /* ignore */
        }
      },
    });

    for (const signalName of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const handler = () => {
        try {
          child.kill(signalName);
        } catch {
          /* ignore */
        }
      };
      process.on(signalName, handler);
      stopSignals.push(() => process.off(signalName, handler));
    }

    const childResult = await new Promise((resolve) => {
      child.on("error", (err) => {
        // eslint-disable-next-line no-console
        console.error(err);
        resolve({ type: "code", exitCode: 1, rotationRequested: false });
      });
      child.on("exit", (code, signal) => {
        resolve({
          type: signal ? "signal" : "code",
          signal,
          exitCode: code ?? 1,
          rotationRequested: stoppingForRotation,
        });
      });
    });

    stopWatcher();
    stopSignals.forEach((stop) => stop());

    if (!childResult.rotationRequested) {
      return childResult;
    }

    rotations += 1;
    if (rotations > config.rotationLimit) {
      return childResult;
    }

    const nextState = await readAutorotateState(config.stateFilePath);
    const nextHome = selectBestHome({
      homes: eligibleHomes,
      state: nextState,
      excludeHomes: [activeHome],
    })?.home;

    if (!nextHome) {
      return childResult;
    }

    activeHome = nextHome;
    launchArgs = buildRestartArgs(launchArgs);
  }
}

function createWatcher({ child, activeHome, homes, config, onRotationNeeded }) {
  let timer = null;
  let stopped = false;
  let currentFile = null;
  let currentOffset = 0;
  let lastEventType = null;

  async function poll() {
    if (stopped) {
      return;
    }

    const latestFile =
      (await findLatestRolloutFile(config.sharedSessionsDir)) || currentFile;
    if (latestFile !== currentFile) {
      currentFile = latestFile;
      currentOffset = 0;
    }
    const result = await readNewEvents(currentFile, currentOffset);
    currentOffset = result.offset;

    for (const rawEvent of result.events) {
      const event = extractRelevantEvent(rawEvent);
      if (!event) {
        continue;
      }

      if (event.type === "token_count") {
        await updateHomeState(config.stateFilePath, activeHome, {
          lastPrimaryUsedPercent: event.primaryUsedPercent,
          lastSecondaryUsedPercent: event.secondaryUsedPercent,
          lastResetAt: event.resetAt,
          hasCredits: event.hasCredits,
          unlimited: event.unlimited,
          lastUpdatedAt: Date.now(),
        });
      }

      lastEventType = event.type;

      const state = await readAutorotateState(config.stateFilePath);
      const current = selectBestHome({
        homes,
        state,
        excludeHomes: homes.filter((home) => home !== activeHome),
      });
      const next = selectBestHome({
        homes,
        state,
        excludeHomes: [activeHome],
      });

      if (
        current &&
        next &&
        shouldRotateAfterTurn({
          lastEventType,
          activeHome,
          nextHome: next.home,
          thresholdPercent: config.primaryThresholdPercent,
          minScoreDelta: config.minScoreDelta,
          activeScore: current.score,
          nextScore: next.score,
          state,
        })
      ) {
        onRotationNeeded();
        return;
      }
    }

    timer = setTimeout(() => {
      poll().catch(() => {
        timer = setTimeout(() => poll().catch(() => {}), config.pollIntervalMs);
      });
    }, config.pollIntervalMs);
  }

  poll().catch(() => {});

  return () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
    if (!child.killed) {
      timer = null;
    }
  };
}

async function runChild(binary, childArgs, childEnv) {
  const child = spawn(binary, childArgs, {
    stdio: "inherit",
    env: childEnv,
  });

  child.on("error", (err) => {
    // Typically triggered when the binary is missing or not executable.
    // eslint-disable-next-line no-console
    console.error(err);
  });

  ["SIGINT", "SIGTERM", "SIGHUP"].forEach((sig) => {
    process.on(sig, () => {
      if (child.killed) {
        return;
      }
      try {
        child.kill(sig);
      } catch {
        /* ignore */
      }
    });
  });

  return new Promise((resolve) => {
    child.on("exit", (code, signal) => {
      if (signal) {
        resolve({ type: "signal", signal });
      } else {
        resolve({ type: "code", exitCode: code ?? 1 });
      }
    });
  });
}

function exitWithChildResult(childResult) {
  if (childResult.type === "signal") {
    process.kill(process.pid, childResult.signal);
    return;
  }

  process.exit(childResult.exitCode);
}
