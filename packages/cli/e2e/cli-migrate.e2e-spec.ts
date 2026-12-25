import { afterEach, describe, expect, it } from 'vitest';

import { CliTestProject, createTestProject } from './cli-test-utils.js';

describe('CLI Migrate Command E2E', () => {
    let testProject: CliTestProject;

    afterEach(() => {
        if (testProject) {
            testProject.cleanup();
        }
    });

    describe('CLI command execution', () => {
        it('should show help when no arguments provided', async () => {
            testProject = createTestProject('help-test');

            // CLI shows help but exits with code 1 when no arguments provided
            const result = await testProject.runCliCommand([], { expectError: true });
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain('Usage:');
        });

        it('should show version when --version flag is used', async () => {
            testProject = createTestProject('version-test');

            const result = await testProject.runCliCommand(['--version']);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toMatch(/\d+\.\d+\.\d+/); // Should contain version number
        });

        it('should handle invalid commands gracefully', async () => {
            testProject = createTestProject('invalid-command-test');

            const result = await testProject.runCliCommand(['invalid-command'], { expectError: true });
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr.toLowerCase()).toContain('unknown command');
        });
    });
});
