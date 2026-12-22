import { expect } from 'vitest';

export async function expectRejects(operation: () => Promise<unknown>, message: string) {
    await expect(operation()).rejects.toThrow(message);
}
