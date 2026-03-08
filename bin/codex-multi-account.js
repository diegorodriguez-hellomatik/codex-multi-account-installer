#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";
import { installPatch, readStatus, restorePatch } from "../lib/installer.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const assetsDir = path.resolve(__dirname, "..", "assets");

const [command = "install"] = process.argv.slice(2);

if (command === "install") {
  const status = await installPatch({ assetsDir });
  printStatus("Installed patch", status);
} else if (command === "status") {
  const status = await readStatus();
  printStatus("Current status", status);
} else if (command === "uninstall") {
  const status = await restorePatch();
  printStatus("Restored original Codex wrapper", status);
} else if (command === "help" || command === "--help" || command === "-h") {
  printHelp();
} else {
  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}

function printHelp() {
  console.log("Usage:");
  console.log("  codex-multi-account install");
  console.log("  codex-multi-account status");
  console.log("  codex-multi-account uninstall");
}

function printStatus(title, status) {
  console.log(title);
  if (!status.installed) {
    console.log("  codex_installed=false");
    return;
  }

  console.log(`  codex_installed=true`);
  console.log(`  codex_bin=${status.codexBin}`);
  console.log(`  package_root=${status.packageRoot}`);
  console.log(`  package_manager=${status.packageManager}`);
  console.log(`  patched=${status.patched}`);
  console.log(`  backup_present=${status.backupPresent}`);
  if (status.version) {
    console.log(`  codex_version=${status.version}`);
  }
}
