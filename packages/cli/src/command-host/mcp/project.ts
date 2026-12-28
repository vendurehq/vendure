import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** The `@vendure/cli` that Node resolves from a directory, as `npx` uses it from there. */
export interface ResolvedCli {
    /** The package directory, with symlinks resolved. */
    dir: string;
    version: string;
    /** The absolute path of the `vendure` binary. */
    bin: string;
}

/** The `@vendure/cli` a directory resolves through `node_modules`, or `undefined` when there is none. */
export function resolveCliFrom(dir: string): ResolvedCli | undefined {
    let packageJsonPath: string;
    try {
        packageJsonPath = createRequire(path.join(dir, 'noop.js')).resolve('@vendure/cli/package.json');
    } catch {
        return undefined;
    }
    const packageDir = fs.realpathSync(path.dirname(packageJsonPath));
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')) as {
        version: string;
        bin?: string | Record<string, string>;
    };
    const bin = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.vendure;
    return {
        dir: packageDir,
        version: packageJson.version,
        bin: path.join(packageDir, bin ?? 'dist/cli.js'),
    };
}

/** The result of checking that `vendure mcp` runs from the project's own `@vendure/cli`. */
export type ProjectCliCheck =
    | { ok: true }
    | { ok: false; reason: 'not-installed'; project: string; running: string; runningVersion: string }
    | {
          ok: false;
          reason: 'other-cli';
          project: string;
          running: string;
          runningVersion: string;
          local: ResolvedCli;
      };

/**
 * Checks that the running CLI is the one the project installs. `npx --no` runs a globally
 * installed `@vendure/cli` when the folder it was started in has none, and an old global version
 * would serve the wrong commands. `runningDir` is the package directory of the running CLI.
 */
export function checkProjectCli(
    projectDir: string,
    runningDir: string,
    runningVersion: string,
): ProjectCliCheck {
    const local = resolveCliFrom(projectDir);
    const running = fs.realpathSync(runningDir);
    if (!local) {
        return { ok: false, reason: 'not-installed', project: projectDir, running, runningVersion };
    }
    if (local.dir !== running) {
        return { ok: false, reason: 'other-cli', project: projectDir, running, runningVersion, local };
    }
    return { ok: true };
}
