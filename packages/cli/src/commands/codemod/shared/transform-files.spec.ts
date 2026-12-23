import { getHeapStatistics } from 'node:v8';
import { Project } from 'ts-morph';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { report } from './report.js';
import { transformFiles } from './transform-files.js';

vi.mock('./report.js', () => ({ report: { info: vi.fn(), warn: vi.fn(), progress: vi.fn() } }));
vi.mock('node:v8', () => ({ getHeapStatistics: vi.fn() }));

const MB = 1024 * 1024;

function setHeap(usedMb: number, limitMb: number) {
    vi.mocked(getHeapStatistics).mockReturnValue({
        used_heap_size: usedMb * MB,
        heap_size_limit: limitMb * MB,
    } as ReturnType<typeof getHeapStatistics>);
}

// OSS-2095: Node.js aborts without a message when the heap is full
describe('transformFiles memory warning', () => {
    const project = new Project({ useInMemoryFileSystem: true });
    const files = ['a', 'b', 'c'].map(name => project.createSourceFile(`${name}.ts`, ''));

    beforeEach(() => vi.mocked(report.warn).mockClear());

    it('names the memory setting once when the heap is almost full', () => {
        setHeap(3500, 4096);
        transformFiles(files, () => 1);
        expect(report.warn).toHaveBeenCalledTimes(1);
        expect(vi.mocked(report.warn).mock.calls[0][0]).toContain('NODE_OPTIONS=--max-old-space-size=8192');
    });

    it('names a larger heap than the one in use', () => {
        setHeap(8000, 8192);
        transformFiles(files, () => 1);
        expect(vi.mocked(report.warn).mock.calls[0][0]).toContain('--max-old-space-size=16384');
    });

    it('says nothing while there is memory left', () => {
        setHeap(1000, 4096);
        transformFiles(files, () => 1);
        expect(report.warn).not.toHaveBeenCalled();
    });
});
