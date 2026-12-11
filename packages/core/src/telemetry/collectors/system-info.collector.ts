import { Injectable } from '@nestjs/common';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { toMemoryBucket } from '../helpers/range-bucket.helper';
import { MemoryBucket, TelemetryRuntime } from '../telemetry.types';

export interface SystemInfo {
    nodeVersion: string;
    platform: string;
    runtime: TelemetryRuntime;
}

const LOCKFILE_TO_PACKAGE_MANAGER: Array<{ file: string; manager: NonNullable<TelemetryRuntime['packageManager']> }> = [
    { file: 'pnpm-lock.yaml', manager: 'pnpm' },
    { file: 'bun.lock', manager: 'bun' },
    { file: 'bun.lockb', manager: 'bun' },
    { file: 'yarn.lock', manager: 'yarn' },
    { file: 'package-lock.json', manager: 'npm' },
];

const CGROUP_V2_MEMORY_MAX = '/sys/fs/cgroup/memory.max';
const CGROUP_V1_MEMORY_LIMIT = '/sys/fs/cgroup/memory/memory.limit_in_bytes';
// Values above 1 TiB indicate an effectively unlimited container cgroup.
const MAX_REASONABLE_CONTAINER_MEMORY_BYTES = 1024 * 2 ** 30;

/**
 * Collects basic system and runtime information for telemetry.
 * Each runtime sub-field is resolved independently so that a single
 * failure never prevents the others from being reported.
 */
@Injectable()
export class SystemInfoCollector {
    collect(): SystemInfo {
        return {
            nodeVersion: process.version,
            platform: `${os.platform()} ${os.arch()}`,
            runtime: this.collectRuntime(),
        };
    }

    private collectRuntime(): TelemetryRuntime {
        const runtime: TelemetryRuntime = {
            runtimeType: this.getRuntimeType(),
            packageManager: this.getPackageManager(),
            tsNode: this.getTsNode(),
            cpuCount: this.getCpuCount(),
            totalMemoryGb: this.getTotalMemoryGb(),
        };
        const moduleFormat = this.getModuleFormat();
        if (moduleFormat) {
            runtime.moduleFormat = moduleFormat;
        }
        const containerMemoryLimitGb = this.getContainerMemoryLimitGb();
        if (containerMemoryLimitGb !== undefined) {
            runtime.containerMemoryLimitGb = containerMemoryLimitGb;
        }
        const processMemoryRssBucket = this.getProcessMemoryRssBucket();
        if (processMemoryRssBucket) {
            runtime.processMemoryRssBucket = processMemoryRssBucket;
        }
        return runtime;
    }

    private getRuntimeType(): TelemetryRuntime['runtimeType'] {
        try {
            if ((process.versions as Record<string, string>).bun) {
                return 'bun';
            }
            if ((process.versions as Record<string, string>).deno) {
                return 'deno';
            }
            return 'node';
        } catch {
            return undefined;
        }
    }

    private getPackageManager(): TelemetryRuntime['packageManager'] {
        try {
            // Mirrors the parsing in packages/create/src/helpers.ts
            const name = process.env.npm_config_user_agent?.split(' ')[0]?.split('/')[0];
            if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') {
                return name;
            }
            // Containers running `node dist/index.js` directly lack npm_config_user_agent;
            // fall back to checking for a lockfile in the working directory.
            const cwd = process.cwd();
            for (const { file, manager } of LOCKFILE_TO_PACKAGE_MANAGER) {
                if (fs.existsSync(path.join(cwd, file))) {
                    return manager;
                }
            }
            return 'unknown';
        } catch {
            return undefined;
        }
    }

    private getModuleFormat(): TelemetryRuntime['moduleFormat'] {
        try {
            const pkgPath = path.join(process.cwd(), 'package.json');
            if (!fs.existsSync(pkgPath)) {
                return undefined;
            }
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
            return pkg?.type === 'module' ? 'esm' : 'cjs';
        } catch {
            return undefined;
        }
    }

    private getTsNode(): boolean | undefined {
        try {
            return !!(process as any)[Symbol.for('ts-node.register.instance')];
        } catch {
            return undefined;
        }
    }

    private getCpuCount(): number | undefined {
        try {
            const count = os.cpus().length;
            return count > 0 ? count : undefined;
        } catch {
            return undefined;
        }
    }

    private getTotalMemoryGb(): number | undefined {
        try {
            return Math.round(os.totalmem() / 2 ** 30);
        } catch {
            return undefined;
        }
    }

    private getContainerMemoryLimitGb(): number | undefined {
        try {
            const hostTotalBytes = os.totalmem();
            for (const cgroupPath of [CGROUP_V2_MEMORY_MAX, CGROUP_V1_MEMORY_LIMIT]) {
                if (!fs.existsSync(cgroupPath)) {
                    continue;
                }
                const raw = fs.readFileSync(cgroupPath, 'utf-8').trim();
                if (!raw || raw === 'max') {
                    continue;
                }
                const bytes = Number(raw);
                if (
                    !Number.isFinite(bytes) ||
                    bytes <= 0 ||
                    bytes > MAX_REASONABLE_CONTAINER_MEMORY_BYTES ||
                    (hostTotalBytes > 0 && bytes >= hostTotalBytes)
                ) {
                    continue;
                }
                return Math.round((bytes / 2 ** 30) * 10) / 10;
            }
            return undefined;
        } catch {
            return undefined;
        }
    }

    private getProcessMemoryRssBucket(): MemoryBucket | undefined {
        try {
            const rss = process.memoryUsage().rss;
            return Number.isFinite(rss) && rss > 0 ? toMemoryBucket(rss) : undefined;
        } catch {
            return undefined;
        }
    }
}
