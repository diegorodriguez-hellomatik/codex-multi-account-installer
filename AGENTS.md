# AGENTS.md

## Purpose

This repo ships a small installer that patches the official `@openai/codex` package already installed on the user's machine. It does not replace Codex with a forked build.

## Primary workflow

1. `bin/codex-multi-account.js` is the CLI entrypoint.
2. `lib/installer.js` contains the install, uninstall, status, and detection logic.
3. `assets/codex.js` and `assets/autorotate.js` are the wrapper files copied into the installed Codex package.
4. `test/installer.test.js` verifies the installer helpers against a fake package root.

## Constraints

- Keep the installer standalone and easy to run with `npx`.
- Default behavior must install `@openai/codex` automatically if it is missing.
- Uninstall must restore the original `bin/codex.js` from backup when possible.
- Do not hardcode user-specific paths in shipped code.
- Treat `assets/` as the runtime payload that gets copied into the target package.

## When editing

- Prefer small, testable helpers in `lib/installer.js`.
- Update tests before changing install behavior.
- If `assets/` change, verify that install/uninstall still work.
- Preserve compatibility with wrapper-style shell functions that prepend flags such as `--yolo`.

## Verification

Run:

```bash
npm test
node --check bin/codex-multi-account.js
node --check lib/installer.js
```
