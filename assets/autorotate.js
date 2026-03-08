import { constants as fsConstants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PRIMARY_THRESHOLD_PERCENT = 92;
export const DEFAULT_MIN_SCORE_DELTA = 50;
export const DEFAULT_ROTATION_LIMIT = 3;
export const DEFAULT_POLL_INTERVAL_MS = 1000;

export function defaultAutorotateHomes(homeDir = os.homedir()) {
  return [1, 2, 3, 4].map((index) => path.join(homeDir, `.codex-${index}`));
}

export function defaultSharedStateDir(homeDir = os.homedir()) {
  return path.join(homeDir, ".codex-shared");
}

export function defaultSharedSessionsDir(homeDir = os.homedir()) {
  return path.join(defaultSharedStateDir(homeDir), "sessions");
}

export function defaultStateFilePath(homeDir = os.homedir()) {
  return path.join(defaultSharedStateDir(homeDir), "autorotate-state.json");
}

export function isAccountsInvocation(args) {
  return parseAccountsInvocation(args) !== null;
}

export function parseAccountsInvocation(args) {
  const index = args.findIndex(
    (arg) => arg === "accounts" || arg === "account",
  );
  if (index === -1) {
    return null;
  }

  return {
    commandIndex: index,
    commandName: args[index],
    action: args[index + 1] ?? null,
    leadingArgs: args.slice(0, index),
    trailingArgs: args.slice(index + 2),
  };
}

export function isInteractiveInvocation(args) {
  const subcommand = detectTopLevelSubcommand(args);
  return (
    subcommand === null || subcommand === "resume" || subcommand === "fork"
  );
}

export function buildRestartArgs(args) {
  const subcommand = detectTopLevelSubcommand(args);
  if (subcommand === "resume") {
    return args.includes("--last")
      ? [...args]
      : ["resume", "--last", ...args.slice(1)];
  }

  if (subcommand === "fork") {
    return [
      "resume",
      "--last",
      ...args.slice(1).filter((arg) => arg !== "--last"),
    ];
  }

  return ["resume", "--last", ...args];
}

export async function readAutorotateState(statePath) {
  try {
    const raw = await readFile(statePath, "utf8");
    return normalizeState(JSON.parse(raw));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { homes: {} };
    }
    throw error;
  }
}

export async function writeAutorotateState(statePath, state) {
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(
    statePath,
    `${JSON.stringify(normalizeState(state), null, 2)}\n`,
    "utf8",
  );
}

export function scoreHome(snapshot = {}) {
  const primary = numericOr(snapshot.lastPrimaryUsedPercent, 999);
  const secondary = numericOr(snapshot.lastSecondaryUsedPercent, 999);
  const unlimitedBonus = snapshot.unlimited ? -1000 : 0;
  const creditsBonus = snapshot.hasCredits ? -100 : 0;
  const stalenessPenalty =
    snapshot.lastUpdatedAt === undefined || snapshot.lastUpdatedAt === null
      ? 10_000
      : 0;
  return (
    primary * 1000 +
    secondary +
    stalenessPenalty +
    unlimitedBonus +
    creditsBonus
  );
}

export function selectBestHome({
  homes,
  state,
  nowMs = Date.now(),
  excludeHomes = [],
}) {
  let best = null;

  for (const home of homes) {
    if (excludeHomes.includes(home)) {
      continue;
    }

    const snapshot = state?.homes?.[home] ?? {};
    const cooldownUntil = numericOr(snapshot.cooldownUntil, 0);
    if (cooldownUntil > nowMs) {
      continue;
    }

    const score = scoreHome(snapshot);
    if (best === null || score < best.score) {
      best = { home, score, snapshot };
    }
  }

  return best;
}

export function shouldRotateAfterTurn({
  lastEventType,
  activeHome,
  nextHome,
  thresholdPercent = DEFAULT_PRIMARY_THRESHOLD_PERCENT,
  minScoreDelta = DEFAULT_MIN_SCORE_DELTA,
  activeScore,
  nextScore,
  state,
}) {
  if (lastEventType !== "task_complete") {
    return false;
  }

  if (!activeHome || !nextHome || activeHome === nextHome) {
    return false;
  }

  const activeSnapshot = state?.homes?.[activeHome];
  if (!activeSnapshot) {
    return false;
  }

  const primaryUsed = numericOr(activeSnapshot.lastPrimaryUsedPercent, -1);
  if (primaryUsed < thresholdPercent) {
    return false;
  }

  return activeScore - nextScore >= minScoreDelta;
}

export function resolveAutorotateConfig(env = process.env) {
  const explicit = env.CODEX_AUTOROTATE;
  const enabled = explicit === undefined ? true : explicit !== "0";
  const homeDir = env.HOME || os.homedir();
  const homes = parseHomesEnv(env.CODEX_AUTOROTATE_HOMES, homeDir);

  return {
    enabled,
    homeDir,
    homes,
    primaryThresholdPercent: parsePositiveNumber(
      env.CODEX_AUTOROTATE_PRIMARY_THRESHOLD_PERCENT,
      DEFAULT_PRIMARY_THRESHOLD_PERCENT,
    ),
    minScoreDelta: parsePositiveNumber(
      env.CODEX_AUTOROTATE_MIN_SCORE_DELTA,
      DEFAULT_MIN_SCORE_DELTA,
    ),
    rotationLimit: parsePositiveNumber(
      env.CODEX_AUTOROTATE_MAX_ROTATIONS,
      DEFAULT_ROTATION_LIMIT,
    ),
    pollIntervalMs: parsePositiveNumber(
      env.CODEX_AUTOROTATE_POLL_INTERVAL_MS,
      DEFAULT_POLL_INTERVAL_MS,
    ),
    sharedStateDir:
      env.CODEX_AUTOROTATE_SHARED_STATE_DIR || defaultSharedStateDir(homeDir),
    sharedSessionsDir:
      env.CODEX_AUTOROTATE_SHARED_SESSIONS_DIR ||
      defaultSharedSessionsDir(homeDir),
    stateFilePath:
      env.CODEX_AUTOROTATE_STATE_FILE || defaultStateFilePath(homeDir),
  };
}

export async function homeHasAuth(home) {
  try {
    await access(path.join(home, "auth.json"), fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function listEligibleHomes(homes) {
  const eligible = [];
  for (const home of homes) {
    if (await homeHasAuth(home)) {
      eligible.push(home);
    }
  }
  return eligible;
}

export async function findNextAvailableHome(homes) {
  for (const home of homes) {
    if (!(await homeHasAuth(home))) {
      return home;
    }
  }
  return null;
}

export async function bootstrapHome(home, options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const sharedSessionsDir =
    options.sharedSessionsDir || defaultSharedSessionsDir(homeDir);
  const sharedStateDir =
    options.sharedStateDir || defaultSharedStateDir(homeDir);
  const legacyConfigDir = path.join(homeDir, ".codex");

  await mkdir(home, { recursive: true });
  await mkdir(sharedStateDir, { recursive: true });
  await mkdir(sharedSessionsDir, { recursive: true });
  await ensureSharedSessionsLink(home, sharedSessionsDir);
  await ensureOptionalSymlink(
    path.join(home, "config.toml"),
    path.join(legacyConfigDir, "config.toml"),
  );
  await ensureOptionalSymlink(
    path.join(home, "instructions.md"),
    path.join(legacyConfigDir, "instructions.md"),
  );
}

export async function updateHomeState(statePath, home, patch) {
  const state = await readAutorotateState(statePath);
  state.homes[home] = {
    ...(state.homes[home] ?? {}),
    ...patch,
  };
  await writeAutorotateState(statePath, state);
  return state;
}

export async function listConfiguredAccounts({ homes, state }) {
  const configured = [];

  for (const home of homes) {
    if (!(await homeHasAuth(home))) {
      continue;
    }

    const metadata = await readAccountMetadata(home);
    configured.push({
      home,
      slot: parseHomeSlot(home),
      score: scoreHome(state?.homes?.[home] ?? {}),
      primaryUsedPercent: state?.homes?.[home]?.lastPrimaryUsedPercent ?? null,
      secondaryUsedPercent:
        state?.homes?.[home]?.lastSecondaryUsedPercent ?? null,
      cooldownUntil: state?.homes?.[home]?.cooldownUntil ?? null,
      ...metadata,
    });
  }

  return configured.sort(compareAccounts);
}

export function resolveAccountTarget(homes, target) {
  if (!target) {
    return null;
  }

  if (homes.includes(target)) {
    return target;
  }

  const index = Number(target);
  if (Number.isInteger(index) && index >= 1 && index <= homes.length) {
    return homes[index - 1];
  }

  return null;
}

export async function removeAccount(home, statePath) {
  try {
    await unlink(path.join(home, "auth.json"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  const state = await readAutorotateState(statePath);
  delete state.homes[home];
  await writeAutorotateState(statePath, state);
}

export async function findLatestRolloutFile(sessionsDir) {
  let latest = null;
  let latestMtimeMs = -1;

  async function walk(currentDir) {
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") {
        return;
      }
      throw error;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
        continue;
      }

      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) {
        continue;
      }

      const entryStat = await stat(entryPath);
      if (entryStat.mtimeMs > latestMtimeMs) {
        latest = entryPath;
        latestMtimeMs = entryStat.mtimeMs;
      }
    }
  }

  await walk(sessionsDir);
  return latest;
}

export async function readNewEvents(filePath, offset) {
  if (!filePath) {
    return { offset, events: [] };
  }

  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { offset, events: [] };
    }
    throw error;
  }

  const nextOffset = raw.length;
  if (offset >= nextOffset) {
    return { offset: nextOffset, events: [] };
  }

  const chunk = raw.slice(offset);
  const events = chunk
    .split("\n")
    .filter(Boolean)
    .map((line) => safeJsonParse(line))
    .filter(Boolean);
  return { offset: nextOffset, events };
}

export function extractRelevantEvent(event) {
  if (event?.type !== "event_msg") {
    return null;
  }

  const payloadType = event.payload?.type;
  if (payloadType === "token_count") {
    const rateLimits = event.payload?.rate_limits ?? {};
    return {
      type: "token_count",
      primaryUsedPercent: numericOr(rateLimits.primary?.used_percent, null),
      secondaryUsedPercent: numericOr(rateLimits.secondary?.used_percent, null),
      resetAt: numericOr(rateLimits.primary?.resets_at, null),
      unlimited: Boolean(rateLimits.credits?.unlimited),
      hasCredits: Boolean(rateLimits.credits?.has_credits),
    };
  }

  if (payloadType === "task_complete") {
    return { type: "task_complete" };
  }

  return null;
}

export function createChildEnv(baseEnv, home) {
  return {
    ...baseEnv,
    CODEX_HOME: home,
    CODEX_AUTOROTATE_CHILD: "1",
  };
}

function normalizeState(state) {
  return {
    homes: { ...(state?.homes ?? {}) },
  };
}

function numericOr(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function parsePositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseHomesEnv(value, homeDir) {
  if (!value) {
    return defaultAutorotateHomes(homeDir);
  }

  return value
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function detectTopLevelSubcommand(args) {
  const knownSubcommands = new Set([
    "account",
    "accounts",
    "exec",
    "review",
    "login",
    "logout",
    "mcp",
    "mcp-server",
    "app-server",
    "app",
    "completion",
    "sandbox",
    "debug",
    "execpolicy",
    "apply",
    "resume",
    "fork",
    "cloud",
    "cloud-tasks",
    "responses-api-proxy",
    "stdio-to-uds",
    "features",
  ]);

  const firstToken = args[0];
  if (!firstToken || firstToken.startsWith("-")) {
    return null;
  }

  return knownSubcommands.has(firstToken) ? firstToken : null;
}

async function readAccountMetadata(home) {
  const raw = await readFile(path.join(home, "auth.json"), "utf8");
  const auth = JSON.parse(raw);
  const claims = decodeJwtPayload(auth?.tokens?.id_token);
  const oauthClaims = claims?.["https://api.openai.com/auth"] ?? {};

  return {
    email: claims?.email ?? null,
    accountId:
      auth?.tokens?.account_id ?? oauthClaims.chatgpt_account_id ?? null,
    planType: oauthClaims.chatgpt_plan_type ?? null,
  };
}

function decodeJwtPayload(token) {
  if (!token || typeof token !== "string") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length < 2) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function parseHomeSlot(home) {
  const match = /\.codex-(\d+)$/.exec(home);
  return match ? Number(match[1]) : null;
}

function compareAccounts(a, b) {
  if (a.slot !== null && b.slot !== null) {
    return a.slot - b.slot;
  }
  if (a.slot !== null) {
    return -1;
  }
  if (b.slot !== null) {
    return 1;
  }
  return a.home.localeCompare(b.home);
}

async function ensureSharedSessionsLink(home, sharedSessionsDir) {
  const sessionsPath = path.join(home, "sessions");

  try {
    const existing = await lstat(sessionsPath);
    if (existing.isSymbolicLink()) {
      const existingRealpath = await realpath(sessionsPath);
      const sharedRealpath = await realpath(sharedSessionsDir);
      if (existingRealpath === sharedRealpath) {
        return;
      }
      await unlink(sessionsPath);
    } else {
      return;
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  await symlink(sharedSessionsDir, sessionsPath);
}

async function ensureOptionalSymlink(linkPath, targetPath) {
  try {
    await access(linkPath, fsConstants.F_OK);
    return;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  try {
    await access(targetPath, fsConstants.R_OK);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return;
    }
    throw error;
  }

  await symlink(targetPath, linkPath);
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
