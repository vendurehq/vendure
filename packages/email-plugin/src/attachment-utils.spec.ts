import { describe, expect, it } from 'vitest';

import { deserializeAttachments, serializeAttachments } from './attachment-utils';

describe('attachment-utils', () => {
    describe('serializeAttachments()', () => {
        it('fills the unset optional properties with null', async () => {
            const [serialized] = await serializeAttachments([{ path: '/tmp/file.txt' }]);

            expect(serialized).toMatchObject({
                filename: null,
                cid: null,
                encoding: null,
                contentType: null,
                contentTransferEncoding: null,
                contentDisposition: null,
                href: null,
                tls: null,
                headers: null,
                httpHeaders: null,
                path: '/tmp/file.txt',
            });
        });

        it('converts headers to a JSON-safe value', async () => {
            const date = new Date('2024-01-02T03:04:05.000Z');
            const [serialized] = await serializeAttachments([
                {
                    content: 'hello',
                    headers: { 'X-Created': date, 'X-Unset': undefined },
                    httpHeaders: { 'x-token': 'abc', 'x-unset': undefined },
                },
            ]);

            expect(serialized.headers).toEqual({ 'X-Created': date.toISOString() });
            expect(serialized.httpHeaders).toEqual({ 'x-token': 'abc' });
            // The whole serialized attachment must survive a JSON round trip unchanged,
            // as it is passed through the job queue.
            expect(JSON.parse(JSON.stringify(serialized))).toEqual(serialized);
        });
    });

    describe('deserializeAttachments()', () => {
        it('restores string content and headers after a round trip', async () => {
            const serialized = await serializeAttachments([
                { filename: 'a.txt', content: 'hello', headers: { 'X-Test': 'yes' } },
            ]);

            const [attachment] = deserializeAttachments(JSON.parse(JSON.stringify(serialized)));

            expect(attachment.filename).toBe('a.txt');
            expect(attachment.content).toBe('hello');
            expect(attachment.headers).toEqual({ 'X-Test': 'yes' });
            expect(attachment.cid).toBeUndefined();
        });
    });
});
