import { RequestContext } from '@vendure/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { SharpAssetPreviewStrategy } from './sharp-asset-preview-strategy';

describe('SharpAssetPreviewStrategy', () => {
    const frameColors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00'];
    const delay = [100, 200, 300, 400];

    function generatePreview(
        image: Buffer,
        format: string,
        config?: ConstructorParameters<typeof SharpAssetPreviewStrategy>[0],
    ): Promise<Buffer> {
        const strategy = new SharpAssetPreviewStrategy(config);
        return strategy.generatePreviewImage({} as RequestContext, `image/${format}`, image);
    }

    function createFrame(background: string) {
        return sharp({ create: { width: 100, height: 50, channels: 3, background } });
    }

    /**
     * Creates a 100x50 animation in which every frame has a different color.
     */
    async function createAnimatedImage(format: 'webp' | 'gif'): Promise<Buffer> {
        const frames = await Promise.all(frameColors.map(color => createFrame(color).png().toBuffer()));
        const image = sharp(frames, { join: { animated: true } });
        return (format === 'gif' ? image.gif({ delay }) : image.webp({ delay })).toBuffer();
    }

    /**
     * Returns the color of each frame. Channels are rounded to `00` or `ff`, since lossy encoding
     * shifts them slightly.
     */
    async function getFrameColors(image: Buffer): Promise<string[]> {
        const { pages = 1 } = await sharp(image).metadata();
        return Promise.all(
            Array.from({ length: pages }, async (_, page) => {
                const { channels } = await sharp(image, { page }).stats();
                const rgb = channels.slice(0, 3).map(({ mean }) => (mean > 127 ? 'ff' : '00'));
                return '#' + rgb.join('');
            }),
        );
    }

    it.each(['jpeg', 'png', 'webp', 'gif'] as const)(
        'generates a still preview of a still %s',
        async format => {
            const input = await createFrame(frameColors[0]).toFormat(format).toBuffer();

            const preview = await generatePreview(input, format, { maxWidth: 50, maxHeight: 50 });

            const metadata = await sharp(preview).metadata();
            expect(metadata).toMatchObject({ format, width: 50, height: 25 });
            expect(metadata.pages ?? 1).toBe(1);
        },
    );

    it('falls back to the file icon for a truncated image', async () => {
        const image = await createFrame(frameColors[0]).jpeg().toBuffer();

        const preview = await generatePreview(image.subarray(0, -10), 'jpeg');

        expect((await sharp(preview).metadata()).format).toBe('png');
    });

    // #6689 — the preview of an animated WebP or GIF should not drop the animation
    describe('animated images', () => {
        it.each(['webp', 'gif'] as const)('keeps every frame of a %s', async format => {
            const preview = await generatePreview(await createAnimatedImage(format), format);

            const metadata = await sharp(preview, { animated: true }).metadata();
            expect(metadata).toMatchObject({ format, width: 100, pageHeight: 50, pages: 4, delay });
            expect(await getFrameColors(preview)).toEqual(frameColors);
        });

        it.each(['webp', 'gif'] as const)('scales down every frame of a large %s', async format => {
            const preview = await generatePreview(await createAnimatedImage(format), format, {
                maxWidth: 50,
                maxHeight: 50,
            });

            const metadata = await sharp(preview, { animated: true }).metadata();
            expect(metadata).toMatchObject({ format, width: 50, pageHeight: 25, pages: 4, delay });
            expect(await getFrameColors(preview)).toEqual(frameColors);
        });

        it('compares the maximum height with a single frame', async () => {
            // A frame is 50 pixels high, but all of them together are 200 pixels high
            const preview = await generatePreview(await createAnimatedImage('webp'), 'webp', {
                maxWidth: 200,
                maxHeight: 100,
            });

            const metadata = await sharp(preview, { animated: true }).metadata();
            expect(metadata).toMatchObject({ width: 100, pageHeight: 50, pages: 4 });
        });

        // Sharp throws for orientation 6, and plays the frames in reverse for orientation 3
        it.each([
            { orientation: 3, dimensions: { width: 100, height: 50 } },
            { orientation: 6, dimensions: { width: 50, height: 100 } },
        ])('uses only the first frame for EXIF orientation $orientation', async testCase => {
            const input = await sharp(await createAnimatedImage('webp'), { animated: true })
                .withMetadata({ orientation: testCase.orientation })
                .toBuffer();

            const preview = await generatePreview(input, 'webp');

            expect(await sharp(preview).metadata()).toMatchObject({ format: 'webp', ...testCase.dimensions });
            expect(await getFrameColors(preview)).toEqual([frameColors[0]]);
        });

        it('falls back to the file icon when a later frame is corrupt', async () => {
            const createGifFrame = (pixelData: number[]) => [
                ...[0x21, 0xf9, 4, 0, 10, 0, 0, 0],
                ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
                ...[2, pixelData.length, ...pixelData, 0],
            ];
            // A 1x1 GIF with two frames, of which only the first has valid pixel data
            const input = Buffer.from([
                ...Buffer.from('GIF89a'),
                ...[1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255],
                ...createGifFrame([0x44, 0x01]),
                ...createGifFrame([0xff, 0xff]),
                0x3b,
            ]);
            expect((await sharp(input).metadata()).pages).toBe(2);

            const preview = await generatePreview(input, 'gif');

            expect((await sharp(preview).metadata()).format).toBe('png');
        });
    });
});
