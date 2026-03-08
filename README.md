# Codex Multi-Account Installer

This repo installs the official `@openai/codex` CLI if needed and patches it with:

- preventive account autorotate
- `codex accounts add`
- `codex accounts list`
- `codex accounts remove <slot|path>`

It patches the user's installed Codex package in place and keeps a backup so the original wrapper can be restored.

## Install

From GitHub:

```bash
npx github:diegorodriguez-hellomatik/codex-multi-account-installer install
```

After publishing to npm:

```bash
npx codex-multi-account-installer install
```

For local development:

```bash
node bin/codex-multi-account.js install
```

## Commands

```bash
codex-multi-account install
codex-multi-account status
codex-multi-account uninstall
```

## What it patches

The installer copies these files into the installed `@openai/codex` package:

- `assets/codex.js` -> `bin/codex.js`
- `assets/autorotate.js` -> `bin/autorotate.js`

It also creates a backup:

- `bin/codex.js.codex-multi-account.bak`

## After install

The user keeps using normal `codex`, but gets the extra commands:

```bash
codex accounts add
codex accounts list
codex accounts remove 2
```

## Development

```bash
npm install
npm test
node --check bin/codex-multi-account.js
node --check lib/installer.js
```
