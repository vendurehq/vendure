# Vendure CLI Command Structure

This document describes the CLI command structure that supports both interactive and non-interactive modes, allowing for guided prompts during development and automated execution in CI/CD environments.

## Overview

The Vendure CLI supports two modes of operation:

- **Interactive Mode**: Provides guided prompts and menus for easy use during development
- **Non-Interactive Mode**: Allows direct command execution with arguments and options, perfect for scripting, CI/CD, and AI agents

Every command except `vendure mcp` is declared with `defineCommand`, which gives it flags, `--json`
output in one envelope, and a Developer MCP tool from one declaration. External packages add
commands the same way and ship a command manifest, and extend the CLI's commands with
`defineCommandExtension`.

## Interactive vs Non-Interactive Mode Detection

A command asks a person for what is missing only when stdin and stdout are TTYs and neither
`--json`, CI nor `VENDURE_CLI_NON_INTERACTIVE` is set. Otherwise it returns `incomplete`, with
the needs that say what to pass. `vendure add` and `vendure migrate` show a menu only to a person,
and otherwise fail with the subcommands to run.

## Available Commands

### Dev Command

The `dev` command starts the development processes for a Vendure project.

```bash
# Start the server, worker and Dashboard
npx vendure dev all

# Start only the server
npx vendure dev server

# Start only the worker
npx vendure dev worker

# Start only the Dashboard
npx vendure dev dashboard

# Start with custom entrypoints
npx vendure dev all --server-entry ./src/server.ts --worker-entry ./src/jobs.ts

# Start the Dashboard with a custom Vite config
npx vendure dev dashboard --vite-config ./config/vite.dashboard.mts

# Start server and worker with the Node.js inspector
npx vendure dev all --inspect

# Start without automatic server/worker reloads
npx vendure dev all --no-reload
```

The server and worker dev targets automatically restart when backend source files change. Dashboard
extension directories are excluded from these restarts because `vendure dev dashboard` runs Vite, which
handles Dashboard hot updates separately.

### Build Command

The `build` command builds a Vendure project.

```bash
# Build the server, worker and Dashboard
npx vendure build all

# Build the server TypeScript project with tsc
npx vendure build server

# Build the worker TypeScript project with tsc
npx vendure build worker

# Build the Dashboard
npx vendure build dashboard
```

By default, server and worker TypeScript configs are discovered in this order:
`tsconfig.server.json`/`tsconfig.worker.json`, then `tsconfig.build.json`, then `tsconfig.json`.

```bash
# Use a custom TypeScript config
npx vendure build server --tsconfig ./tsconfig.server.json

# Use a separate worker TypeScript config
npx vendure build all --tsconfig ./tsconfig.server.json --worker-tsconfig ./tsconfig.worker.json

# Clean output directories before building
npx vendure build all --clean

# Watch source files and rebuild
npx vendure build all --watch

# Show full output from the underlying build tools
npx vendure build all --verbose

# Disable progress rendering for stable logs in scripts or agents
npx vendure build all --no-progress
```

### Start Command

The `start` command starts compiled server and worker entrypoints.

```bash
# Start the server and worker
npx vendure start all

# Start only the server
npx vendure start server

# Start only the worker
npx vendure start worker

# Start with custom compiled entrypoints
npx vendure start all --server-entry ./build/server.js --worker-entry ./build/worker.js
```

### Add Command

`vendure add` shows a menu of the features it can add, at a terminal. Each feature is also its own
command, which takes flags and `--json`, and asks a person at a terminal for what is missing:

```bash
# Show the menu
npx vendure add

# Create a new plugin
npx vendure add plugin my-plugin

# Add an entity to a plugin
npx vendure add entity MyEntity --plugin MyPlugin

# Add an entity with features
npx vendure add entity MyEntity --plugin MyPlugin --custom-fields --translatable

# Add a service to a plugin
npx vendure add service MyService --plugin MyPlugin

# Add a CRUD service for an entity
npx vendure add service MyEntityService --plugin MyPlugin --entity MyEntity

# Add job queue support to a plugin
npx vendure add job-queue --plugin MyPlugin --name my-job --service MyService

# Add GraphQL codegen to a plugin
npx vendure add codegen --plugin MyPlugin

# Add API extension to a plugin
npx vendure add api-extension --plugin MyPlugin --query-name getCustomData --mutation-name updateCustomData

# Add Dashboard extensions to a plugin
npx vendure add dashboard --plugin MyPlugin
```

### Migrate Command

`vendure migrate` shows a menu at a terminal. Each operation is its own command:

```bash
# Show the menu
npx vendure migrate

# Generate a new migration
npx vendure migrate generate my-migration-name

# Run pending migrations
npx vendure migrate run

# Revert the last migration, after showing what it reverts and asking first
npx vendure migrate revert

# Generate migration with custom output directory
npx vendure migrate generate my-migration --out ./custom/migrations
```

## Adding Commands

A new command is declared with `defineCommand`, in `packages/cli/src/commands/<path>/`, with one file for each job. A command that groups others, such as `vendure store check`, has the group in the folder and the command in a subfolder.

| File | Holds |
| --- | --- |
| `<name>.command.ts` | The `defineCommand` call: path, description, keywords, `behavior`, `cli` flags, examples, and lazy `schemas`, `run` and `render` imports. |
| `<name>.schema.ts` | The zod `input` and `output` schemas. They produce the flags, the `--json` output and the MCP tool. |
| `<name>.run.ts` | The implementation. It reports through `ctx`, never prints, never prompts (return `incomplete()`), and starts processes through `ctx.spawn`. |
| `<name>.render.ts` | The terminal output for a result. Only this file formats with `picocolors` or `@clack/prompts`. |
| `<name>.errors.ts` | The errors, declared with `defineError`: a namespaced `code`, an `exit` code, a message and the `fix` steps. |
| `<name>.plan.ts` | Only for a command that previews its changes. |

```typescript
// packages/cli/src/commands/hello/hello.command.ts
import { defineCommand } from '@vendure/common/lib/command';

import { helloErrors } from './hello.errors.js';

export const helloDefinition = defineCommand({
    path: ['hello'],
    description: 'Say hello',
    keywords: ['greeting'],
    schemas: () => import('./hello.schema.js'),
    errors: [helloErrors.failed],
    examples: ['vendure hello'],
    run: () => import('./hello.run.js'),
    render: () => import('./hello.render.js'),
});
```

Add the definition to `coreCommandDefinitions` in `packages/cli/src/command-host/core-commands.ts`. The `import()` calls are lazy so that a command's code does not load at CLI startup. `packages/cli/src/commands/store/check/` is a small complete example, and `commands/dev/` one with a long-running `service`.

Name the option that selects the directory of the Vendure project `--dir` (input field `dir`), never `--project`, which
is reserved for a Vendure Cloud or Console project. `command-host/project-dir-option.spec.ts` checks every command.

## Extending the CLI with Plugins

For how the CLI signs in, the credential rule, `VENDURE_CLOUD_TOKEN` and the login API, see
[Console authentication](../CONSOLE_AUTH.md). Import the login API from `@vendure/cli`.
Project-link setup uses `afterConsoleLink`.

External packages add commands with `defineCommand`, extend the CLI's commands with
`defineCommandExtension`, and ship the command manifest built from them. A CLI plugin, exported
with `defineCliPlugin`, only runs a hook after `vendure console link`. `assertCliPlugin()` refuses
the 3.x keys: a non-empty `commands` with `plugin.commands-removed`, `extendCommands` with
`plugin.extend-commands-removed` and `rootOptions` with `plugin.root-options-removed`.

**The plugin API reference lives in the developer guide**, under
[Extending the CLI](https://docs.vendure.io/guides/developer-guide/cli/#extending-the-cli):
command manifests, extensions and their order, the collision rules, and discovery and
activation. That page is the source of truth for plugin authors; this file covers what a
contributor to the CLI itself needs.

### How startup works

1. `cli.ts` registers `vendure mcp` on Commander. It is the one command not declared with
   `defineCommand`, because it speaks MCP over stdio: its stdout belongs to the protocol, and it
   has no envelope.
2. `resolveCliPlugins()` loads the packages listed in `vendure.cli.plugins`, returning failures
   rather than throwing.
3. The `afterConsoleLink` hooks of the loaded CLI plugins are collected in `CliPluginExtensions`.
   A plugin is reported on stderr and skipped when it cannot be used. The CLI's own commands stay
   registered, which is what keeps `vendure plugins remove` reachable.
4. The command manifests are merged and their commands added to Commander by
   `registerManifestCommands()`. A plugin's top-level commands are grouped in the help under the
   package that declared them.

## File Structure

- `packages/cli/src/cli.ts` - Main CLI entry point
- `packages/cli/src/index.ts` - Public API exports for plugin authors
- `packages/cli/src/command-host/` - Runs the `defineCommand` commands: the manifest merge, the
  Commander adapter, the envelope and the Developer MCP tools
- `packages/cli/src/command-host/core-commands.ts` - The CLI's own `defineCommand` commands
- `packages/cli/src/commands/<path>/` - One folder for each command, laid out as in
  [Adding Commands](#adding-commands)
- `packages/cli/src/commands/mcp/register-mcp-command.ts` - `vendure mcp`, registered on Commander
- `packages/cli/src/shared/cli-plugin.ts` - `defineCliPlugin` / `CliPlugin`
- `packages/cli/src/shared/plugin-extensions.ts` - The hooks of the loaded CLI plugins
- `packages/cli/src/shared/cli-plugin-project-config.ts` - Read/write `vendure.cli` allowlist
- `packages/cli/src/shared/resolve-cli-plugins.ts` - Plugin discovery & loading
