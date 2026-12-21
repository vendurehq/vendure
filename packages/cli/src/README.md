# Vendure CLI Command Structure

This document describes the CLI command structure that supports both interactive and non-interactive modes, allowing for guided prompts during development and automated execution in CI/CD environments.

## Overview

The Vendure CLI supports two modes of operation:

- **Interactive Mode**: Provides guided prompts and menus for easy use during development
- **Non-Interactive Mode**: Allows direct command execution with arguments and options, perfect for scripting, CI/CD, and AI agents

The CLI uses a structured approach where each built-in command owns a
`CliCommandDefinition` next to its implementation. External packages add
commands with `defineCommand` and a command manifest, and extend the built-in
commands through the CLI plugin API (`defineCliPlugin`).

## Command Definition Interface

```typescript
interface CliCommandDefinition {
    name: string; // The command name (e.g., 'add', 'migrate')
    description: string; // Command description shown in help
    arguments?: CliCommandArgument[]; // Optional positional arguments
    options?: CliCommandOption[]; // Optional array of command options
    action: (...args: any[]) => Promise<void | number>; // Command implementation
    subcommands?: CliCommandNode[]; // Commands nested under this one
}
```

A command that groups further commands declares `subcommands` and no action.
Groups can be nested to any depth, and running one without a subcommand prints
its help.

A command may also declare `subcommands` alongside its own action, for a command
that both runs and holds commands below it, e.g. `vendure deploy` with
`vendure deploy plan` under it. Running it without a subcommand runs its action.
Either way its `options` are shared with every command below it, and it cannot
declare positional `arguments`, since the first word after the command name
would then be ambiguous.

```typescript
interface CliCommandGroupDefinition {
    name: string;
    description: string;
    options?: CliCommandOption[]; // Shared by every command in the group
    subcommands: CliCommandNode[]; // A command or a further group
}

type CliCommandNode = CliCommandDefinition | CliCommandGroupDefinition;
```

## Command Extension Interface

A plugin adds to a command that is already registered, instead of replacing it,
so that several plugins can contribute to the same command.

```typescript
interface CliCommandExtension {
    command: string | string[]; // 'dev', or ['config', 'server', 'set']
    description?: string; // Replaces the description in help
    options?: CliCommandOption[]; // Appended to the command's options
    decorate?: CliCommandDecorator; // Wraps the command's action
}

type CliCommandDecorator = (input: CliCommandDecoratorInput) => CliCommandAction;

interface CliCommandDecoratorInput {
    command: Readonly<CliCommandDefinition>; // The command as composed so far
    next: CliCommandAction; // Its action: call it to run everything below
}
```

## Command Context

Commander passes positional arguments first, then the parsed options object and
the `Command` instance. The CLI host appends a `CliCommandContext`, so an action
never has to read or reparse `process.argv`. An action taking `...args` in order
to forward them should read the tail with the exported `readCommandContext()`
and `readCommandOptions()` rather than indexing:

```typescript
interface CliCommandContext<TInheritedOptions extends Record<string, any> = Record<string, any>> {
    inheritedOptions: TInheritedOptions; // Values of the shared options in scope
    commandPath: string[]; // e.g. ['config', 'server', 'set']
}
```

## Option Definition Interface

```typescript
interface CliCommandOption {
    short?: string; // Short flag (e.g., '-p')
    long: string; // Long flag (e.g., '--plugin <name>')
    description: string; // Option description
    required?: boolean; // Whether a value must follow the flag, not whether the flag is required
    defaultValue?: any; // Value used when the flag is absent
    subOptions?: CliCommandOption[]; // Sub-options for complex commands
}
```

## Interactive vs Non-Interactive Mode Detection

`vendure add` and `vendure migrate` run a subcommand through the command host when a feature flag
is given, such as `vendure add -e MyEntity --selected-plugin MyPlugin` for
`vendure add entity MyEntity --plugin MyPlugin`. Without one, they show a menu. The host asks a
person for what is missing only when stdin and stdout are TTYs, and returns `incomplete` otherwise.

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

The `add` command supports both modes for adding features to your Vendure project.

**Interactive Mode:**

```bash
npx vendure add
```

**Non-Interactive Mode:**

```bash
# Create a new plugin
npx vendure add -p MyPlugin

# Add an entity to a plugin
npx vendure add -e MyEntity --selected-plugin MyPlugin

# Add an entity with features
npx vendure add -e MyEntity --selected-plugin MyPlugin --custom-fields --translatable

# Add a service to a plugin
npx vendure add -s MyService --selected-plugin MyPlugin

# Add a CRUD service for an entity
npx vendure add -s MyEntityService --selected-plugin MyPlugin --selected-entity MyEntity

# Add job queue support to a plugin
npx vendure add -j MyPlugin --name my-job --selected-service MyService

# Add GraphQL codegen to a plugin
npx vendure add codegen --plugin MyPlugin

# Add API extension to a plugin
npx vendure add -a MyPlugin --queryName getCustomData --mutationName updateCustomData

# Add Dashboard extensions to a plugin
npx vendure add -d MyPlugin
```

### Migrate Command

The `migrate` command supports both modes for database migration management.

**Interactive Mode:**

```bash
npx vendure migrate
```

**Non-Interactive Mode:**

```bash
# Generate a new migration
npx vendure migrate generate my-migration-name

# Run pending migrations
npx vendure migrate run

# Revert the last migration, after showing what it reverts and asking first
npx vendure migrate revert

# Generate migration with custom output directory
npx vendure migrate generate my-migration --output-dir ./custom/migrations
```

## Command Implementation Patterns

### Basic Command Structure

```typescript
import { runCliCommand } from '../../shared/cli-command-exit';

{
    name: 'add',
    description: 'Add a feature to your Vendure project',
    options: [
        {
            short: '-p',
            long: '--plugin <name>',
            description: 'Create a new plugin with the specified name',
            required: false,
        },
        {
            short: '-e',
            long: '--entity <name>',
            description: 'Add a new entity to a plugin',
            required: false,
        },
        // ... more options
    ],
    action: async (options) => {
        return runCliCommand(async () => {
            const { addCommand } = await import('./add/add');
            await addCommand(options);
        });
    },
}
```

### Command with Sub-Options

```typescript
{
    short: '-j',
    long: '--job-queue [plugin]',
    description: 'Add job-queue support to the specified plugin',
    required: false,
    subOptions: [
        {
            long: '--name <name>',
            description: 'Name for the job queue (required with -j)',
            required: false,
        },
        {
            long: '--selected-service <name>',
            description: 'Name of the service to add the job queue to (required with -j)',
            required: false,
        },
    ],
},
{
    short: '-e',
    long: '--entity <name>',
    description: 'Add a new entity with the specified class name',
    required: false,
    subOptions: [
        {
            long: '--selected-plugin <name>',
            description: 'Name of the plugin to add the entity to (required with -e)',
            required: false,
        },
        {
            long: '--custom-fields',
            description: 'Add custom fields support to the entity',
            required: false,
        },
        {
            long: '--translatable',
            description: 'Make the entity translatable',
            required: false,
        },
    ],
},
{
    short: '-s',
    long: '--service <name>',
    description: 'Add a new service with the specified class name',
    required: false,
    subOptions: [
        {
            long: '--selected-plugin <name>',
            description: 'Name of the plugin to add the service to (required with -s)',
            required: false,
        },
        {
            long: '--selected-entity <name>',
            description: 'An entity of the plugin. The service then has CRUD methods for it',
            required: false,
        },
    ],
}
```

### Non-Interactive Mode Validation

Commands implement validation for non-interactive mode to ensure all required parameters are provided.

### Entity and Service Commands

Entity and service commands now support non-interactive mode with the `--selected-plugin` parameter to specify the target plugin. Both commands support additional options for customization:

- Entity commands support `--custom-fields` and `--translatable` flags
- Service commands support `--selected-entity` to make a CRUD service for an entity

**Example Error Handling:**

```bash
$ npx vendure add -e MyEntity --selected-plugin NonExistentPlugin
Error: Plugin "NonExistentPlugin" not found. Available plugins: MyActualPlugin, AnotherPlugin
```

## Interactive Mode Features

### Timeout Protection

Interactive prompts include timeout protection to prevent hanging in automated environments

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

The older `CliCommandDefinition` shape above (`builtinCommandDefs`) is not for new commands.

## Extending the CLI with Plugins

For how the CLI signs in, the credential rule, `VENDURE_CLOUD_TOKEN` and the login API, see
[Console authentication](../CONSOLE_AUTH.md). Import the login API from `@vendure/cli`.
Project-link setup uses `afterConsoleLink`.

External packages add commands by declaring them with `defineCommand` and
shipping a command manifest. A CLI plugin, exported with `defineCliPlugin`,
adds shared options, extends the built-in commands and runs a hook after
`vendure console link`. It declares no commands: `assertCliPlugin()` refuses a
non-empty `commands` array with `plugin.commands-removed`.

**The plugin API reference lives in the developer guide**, under
[Extending the CLI](https://docs.vendure.io/guides/developer-guide/cli/#extending-the-cli): the
`extendCommands` composition model, shared options and their precedence, the
collision rules, and discovery and activation. That page is the source of truth
for plugin authors; this file covers what a contributor to the CLI itself needs.

### How registration works

1. `cli.ts` builds a `CommandRegistry` and calls `registerAll(builtinCommandDefs)`.
2. `resolveCliPlugins()` loads the packages listed in `vendure.cli.plugins`,
   returning failures rather than throwing.
3. Each loaded plugin goes through `registry.applyPlugin()`, which is the only
   path that enforces the collision rules. It applies the plugin's root options,
   extensions and hooks to a **draft** copy of the registry state and commits
   the draft only if nothing conflicts, so a plugin's contributions are either
   all registered or none are.
4. A plugin that conflicts is reported on stderr and skipped. Built-ins stay
   registered, which is what keeps `vendure plugins remove` reachable.
5. `registerCommands()` walks the resulting tree onto Commander, and groups
   each plugin's shared options under the package that registered them.
6. The command manifests are merged and their commands added to Commander by
   `registerManifestCommands()`. A plugin's top-level manifest commands are
   grouped under the package that declared them.

### Things worth knowing before changing this code

- **Commander accepts an option anywhere on the command line** once the command
  declaring it has been reached, so shared options are declared once on their
  owning command and never copied onto descendants. `registerCommands()` enables
  Commander's `showGlobalOptions` so subcommand help still lists them.
- **The ancestor that declared the shared option wins the parse.** When a
  command declares the same flag as a shared option, Commander gives the value
  to the ancestor, so `fillSharedValues()` writes it into the options object
  Commander passed to the action, and onto the `Command`, so both readings
  agree. Registration rejects the two declarations if they disagree about
  whether a value follows the flag. Covered in `command-registry.spec.ts`.
- **Help is grouped by the package a command or option came from.**
  `getRootOptions()` returns each option paired with the plugin that
  registered it, and `registerCommands()` turns that into Commander's
  `helpGroup()`. The commander adapter does the same for manifest commands.
  Nothing about how a command is invoked changes.
- **Only the root help is grouped.** A subcommand's help shows shared options
  in the `Global Options:` section, which Commander builds as one flat list
  whatever group the options are in, so it mixes the CLI's own with a plugin's.
  Grouping it would mean overriding `Help#formatHelp` and owning a copy of
  Commander's layout. Only top-level commands need a group: a subcommand
  appears only in the help of the command it is nested under, and that
  command's heading already names the package.
- **A sub-option is grouped with its parent**, since the help lists it indented
  under the parent. Splitting them would leave the indented line under nothing.
- **Nothing validates the built-in command definitions at runtime.** They reach
  Commander unchecked, which throws on a duplicate option flag from v13 onwards
  and fails the whole CLI at startup. `builtins.spec.ts` checks them with
  `assertCommandTree()`.
- **Extensions cannot add positional arguments.** Commander passes one argument
  slot per declared positional, so an appended argument would shift the options,
  `Command` and context that an existing action expects.
- **Extension order is `vendure.cli.plugins` order**, so the last listed plugin
  is the outermost wrapper and its decorator runs first.
- **Nodes are never mutated.** `extendNode()` returns new objects, so
  `builtinCommands.<name>` keeps pointing at the original definition and each
  decorator wraps only what was registered before it.

## File Structure

- `packages/cli/src/shared/cli-command-definition.ts` - Interface definitions
- `packages/cli/src/shared/cli-command-options.ts` - Option flag parsing shared by registration and collision checks
- `packages/cli/src/shared/cli-plugin.ts` - `defineCliPlugin` / `CliPlugin`
- `packages/cli/src/shared/cli-plugin-project-config.ts` - Read/write `vendure.cli` allowlist
- `packages/cli/src/shared/command-registry-store.ts` - Command registry (built-ins, plugin extensions and shared options)
- `packages/cli/src/shared/resolve-cli-plugins.ts` - Plugin discovery & loading
- `packages/cli/src/shared/command-registry.ts` - Commander registration utility
- `packages/cli/src/commands/builtins.ts` - Ordered list of built-in command definitions
- `packages/cli/src/commands/<name>/command.ts` - Per-command definition (metadata + lazy action)
- `packages/cli/src/index.ts` - Public API exports for plugin authors
- `packages/cli/src/commands/add/add.ts` - Add command implementation with dual mode support
- `packages/cli/src/commands/migrate/migrate.ts` - Migrate command implementation with dual mode support
- `packages/cli/src/commands/plugins/plugins.ts` - Explicit CLI plugin activation
- `packages/cli/src/utilities/utils.ts` - Utility functions including timeout protection
- `packages/cli/src/cli.ts` - Main CLI entry point
