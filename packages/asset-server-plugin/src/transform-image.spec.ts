import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { getValidBackgroundColor } from './common';
import { ImageTransformParameters } from './config/image-transform-strategy';
import { PresetOnlyStrategy } from './config/preset-only-strategy';
import { Dimensions, Point, resizeToFocalPoint, transformImage } from './transform-image';

describe('resizeToFocalPoint', () => {
    it('no resize, crop left', () => {
        const original: Dimensions = { w: 200, h: 100 };
        const target: Dimensions = { w: 100, h: 100 };
        const focalPoint: Point = { x: 50, y: 50 };
        const result = resizeToFocalPoint(original, target, focalPoint);

        expect(result.width).toBe(200);
        expect(result.height).toBe(100);
        expect(result.region).toEqual({
            left: 0,
            top: 0,
            width: 100,
            height: 100,
        });
    });

    it('no resize, crop top left', () => {
        const original: Dimensions = { w: 200, h: 100 };
        const target: Dimensions = { w: 100, h: 100 };
        const focalPoint: Point = { x: 0, y: 0 };
        const result = resizeToFocalPoint(original, target, focalPoint);

        expect(result.width).toBe(200);
        expect(result.height).toBe(100);
        expect(result.region).toEqual({
            left: 0,
            top: 0,
            width: 100,
            height: 100,
        });
    });

    it('no resize, crop center', () => {
        const original: Dimensions = { w: 200, h: 100 };
        const target: Dimensions = { w: 100, h: 100 };
        const focalPoint: Point = { x: 100, y: 50 };
        const result = resizeToFocalPoint(original, target, focalPoint);

        expect(result.width).toBe(200);
        expect(result.height).toBe(100);
        expect(result.region).toEqual({
            left: 50,
            top: 0,
            width: 100,
            height: 100,
        });
    });

    it('crop with resize', () => {
        const original: Dimensions = { w: 200, h: 100 };
        const target: Dimensions = { w: 25, h: 50 };
        const focalPoint: Point = { x: 50, y: 50 };
        const result = resizeToFocalPoint(original, target, focalPoint);

        expect(result.width).toBe(100);
        expect(result.height).toBe(50);
        expect(result.region).toEqual({
            left: 13,
            top: 0,
            width: 25,
            height: 50,
        });
    });
});

describe('getValidBackgroundColor', () => {
    it('accepts 6-char hex without #', () => {
        expect(getValidBackgroundColor('ffffff')).toBe('#ffffff');
    });

    it('accepts 6-char hex with #', () => {
        expect(getValidBackgroundColor('#F0A703')).toBe('#f0a703');
    });

    it('accepts 3-char shorthand hex', () => {
        expect(getValidBackgroundColor('fff')).toBe('#fff');
    });

    it('accepts 8-char hex with alpha', () => {
        expect(getValidBackgroundColor('ffffff80')).toBe('#ffffff80');
    });

    it('accepts 4-char shorthand hex with alpha', () => {
        expect(getValidBackgroundColor('fff8')).toBe('#fff8');
    });

    it('returns undefined for empty string', () => {
        expect(getValidBackgroundColor('')).toBeUndefined();
    });

    it('returns undefined for non-string input', () => {
        expect(getValidBackgroundColor(undefined)).toBeUndefined();
        expect(getValidBackgroundColor(123)).toBeUndefined();
        expect(getValidBackgroundColor(null)).toBeUndefined();
    });

    it('returns undefined for invalid hex characters', () => {
        expect(getValidBackgroundColor('gggggg')).toBeUndefined();
        expect(getValidBackgroundColor('xyz')).toBeUndefined();
    });

    it('returns undefined for wrong length hex', () => {
        expect(getValidBackgroundColor('ff')).toBeUndefined();
        expect(getValidBackgroundColor('fffff')).toBeUndefined();
        expect(getValidBackgroundColor('fffffffff')).toBeUndefined();
    });
});

describe('transformImage with backgroundColor', () => {
    function createTestPngWithAlpha(width: number, height: number): Promise<Buffer> {
        return sharp({
            create: {
                width,
                height,
                channels: 4,
                background: { r: 255, g: 0, b: 0, alpha: 0.5 },
            },
        })
            .png()
            .toBuffer();
    }

    it('flattens alpha channel with specified background color', async () => {
        const input = await createTestPngWithAlpha(10, 10);
        const result = await transformImage(input, {
            width: 10,
            height: 10,
            mode: 'resize',
            quality: undefined,
            format: 'png',
            fpx: undefined,
            fpy: undefined,
            preset: undefined,
            backgroundColor: '#ffffff',
        });
        const buffer = await result.toBuffer();
        const { channels, hasAlpha } = await sharp(buffer).metadata();
        expect(channels).toBe(3);
        expect(hasAlpha).toBe(false);
    });

    it('preserves alpha channel when no backgroundColor is set', async () => {
        const input = await createTestPngWithAlpha(10, 10);
        const result = await transformImage(input, {
            width: 10,
            height: 10,
            mode: 'resize',
            quality: undefined,
            format: 'png',
            fpx: undefined,
            fpy: undefined,
            preset: undefined,
            backgroundColor: undefined,
        });
        const buffer = await result.toBuffer();
        const { channels, hasAlpha } = await sharp(buffer).metadata();
        expect(channels).toBe(4);
        expect(hasAlpha).toBe(true);
    });
});

// #6689 — transforming an animated WebP or GIF should not drop the animation
describe('transformImage with animated images', () => {
    const frameColors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00'];
    const delay = [100, 200, 300, 400];

    async function transform(input: Buffer, parameters: Partial<ImageTransformParameters>): Promise<Buffer> {
        const image = await transformImage(input, {
            width: undefined,
            height: undefined,
            mode: 'resize',
            quality: undefined,
            format: undefined,
            fpx: undefined,
            fpy: undefined,
            preset: undefined,
            backgroundColor: undefined,
            ...parameters,
        });
        return image.toBuffer();
    }

    /**
     * Creates a 100x50 animation. The left half of each frame is black, and the right half has
     * the color of that frame.
     */
    async function createAnimatedImage(format: 'webp' | 'gif'): Promise<Buffer> {
        const frames = await Promise.all(
            frameColors.map(background =>
                sharp({ create: { width: 50, height: 50, channels: 3, background } })
                    .extend({ left: 50, background: '#000000' })
                    .png()
                    .toBuffer(),
            ),
        );
        const image = sharp(frames, { join: { animated: true } });
        return (format === 'gif' ? image.gif({ delay }) : image.webp({ delay })).toBuffer();
    }

    /**
     * Creates a GIF from raw bytes, because a large animation is slow to encode. Each frame only
     * updates a single pixel, so the file is a few kilobytes whatever its dimensions.
     */
    function createLargeGif(width: number, height: number, frameCount: number): Buffer {
        const screen = Buffer.from([0, 0, 0, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255]);
        screen.writeUInt16LE(width, 0);
        screen.writeUInt16LE(height, 2);
        const frame = Buffer.from([
            ...[0x21, 0xf9, 4, 0, 10, 0, 0, 0],
            ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
            ...[2, 2, 0x44, 1, 0],
        ]);
        const frames = Array.from({ length: frameCount }, () => frame);
        return Buffer.concat([Buffer.from('GIF89a'), screen, ...frames, Buffer.from([0x3b])]);
    }

    /**
     * Returns the color of each frame at the given point. Channels are rounded to `00` or `ff`,
     * since lossy encoding shifts them slightly.
     */
    async function getFrameColorsAt(image: Buffer, x: number, y: number): Promise<string[]> {
        const { data, info } = await sharp(image, { animated: true })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
        const colors: string[] = [];
        for (let row = y; row < info.height; row += info.pageHeight ?? info.height) {
            const offset = (row * info.width + x) * info.channels;
            const channels = [...data.subarray(offset, offset + 3)];
            colors.push('#' + channels.map(value => (value > 127 ? 'ff' : '00')).join(''));
        }
        return colors;
    }

    async function expectStillImage(image: Buffer, dimensions: { width: number; height: number }) {
        const metadata = await sharp(image).metadata();
        expect(metadata.pages ?? 1).toBe(1);
        expect({ width: metadata.width, height: metadata.height }).toEqual(dimensions);
    }

    it.each(['webp', 'gif'] as const)('keeps every frame when resizing a %s', async format => {
        const result = await transform(await createAnimatedImage(format), { width: 50, height: 50 });

        const metadata = await sharp(result, { animated: true }).metadata();
        expect(metadata).toMatchObject({ format, width: 50, pageHeight: 25, pages: 4, delay });
        expect(await getFrameColorsAt(result, 40, 12)).toEqual(frameColors);
    });

    it.each(['webp', 'gif'] as const)('crops every frame of a %s around the center', async format => {
        const result = await transform(await createAnimatedImage(format), {
            width: 20,
            height: 40,
            mode: 'crop',
        });

        const metadata = await sharp(result, { animated: true }).metadata();
        expect(metadata).toMatchObject({ format, width: 20, pageHeight: 40, pages: 4, delay });
        expect(await getFrameColorsAt(result, 4, 20)).toEqual(frameColors.map(() => '#000000'));
        expect(await getFrameColorsAt(result, 15, 20)).toEqual(frameColors);
    });

    it.each(['webp', 'gif'] as const)('crops every frame of a %s around the focal point', async format => {
        const result = await transform(await createAnimatedImage(format), {
            width: 25,
            height: 25,
            mode: 'crop',
            fpx: 0.75,
            fpy: 0.5,
        });

        const metadata = await sharp(result, { animated: true }).metadata();
        expect(metadata).toMatchObject({ format, width: 25, pageHeight: 25, pages: 4, delay });
        // Only the colored half is left when the crop is based on the height of a single frame
        expect(await getFrameColorsAt(result, 4, 12)).toEqual(frameColors);
        expect(await getFrameColorsAt(result, 20, 12)).toEqual(frameColors);
    });

    it('keeps every frame when converting a gif to webp', async () => {
        const result = await transform(await createAnimatedImage('gif'), { width: 50, format: 'webp' });

        const metadata = await sharp(result, { animated: true }).metadata();
        expect(metadata).toMatchObject({ format: 'webp', width: 50, pageHeight: 25, pages: 4, delay });
    });

    it.each(['jpg', 'png', 'avif'] as const)('outputs only the first frame as %s', async format => {
        const result = await transform(await createAnimatedImage('webp'), { width: 50, format });

        await expectStillImage(result, { width: 50, height: 25 });
        expect(await getFrameColorsAt(result, 40, 12)).toEqual([frameColors[0]]);
    });

    it('still crops a still image to its busiest area', async () => {
        const detail = await sharp({
            create: {
                width: 40,
                height: 50,
                channels: 3,
                background: '#000000',
                noise: { type: 'gaussian', mean: 128, sigma: 60 },
            },
        })
            .png()
            .toBuffer();
        const input = await sharp({ create: { width: 200, height: 50, channels: 3, background: '#ffffff' } })
            .composite([{ input: detail, left: 160, top: 0 }])
            .webp({ lossless: true })
            .toBuffer();

        const result = await transform(input, { width: 40, height: 50, mode: 'crop' });

        const { channels } = await sharp(result).stats();
        expect(channels[0].mean).toBeLessThan(200);
    });

    // Sharp throws for orientation 6, and plays the frames in reverse for orientation 3
    it.each([
        { orientation: 3, dimensions: { width: 50, height: 25 } },
        { orientation: 6, dimensions: { width: 25, height: 50 } },
    ])('outputs only the first frame for EXIF orientation $orientation', async testCase => {
        const input = await sharp(await createAnimatedImage('webp'), { animated: true })
            .withMetadata({ orientation: testCase.orientation })
            .toBuffer();

        const result = await transform(input, { width: 50, height: 50 });

        await expectStillImage(result, testCase.dimensions);
    });

    it('outputs only the first frame when all frames together exceed the pixel limit', async () => {
        const result = await transform(createLargeGif(1000, 1000, 300), { width: 50 });

        await expectStillImage(result, { width: 50, height: 50 });
    });

    it('does not turn the pages of a document into an animation', async () => {
        const input = await sharp(await createAnimatedImage('webp'), { animated: true })
            .tiff()
            .toBuffer();
        expect((await sharp(input).metadata()).pages).toBe(4);

        const result = await transform(input, { width: 50, format: 'webp' });

        await expectStillImage(result, { width: 50, height: 25 });
    });
});

describe('PresetOnlyStrategy permittedBackgroundColors', () => {
    const presets = [{ name: 'thumb', width: 100, height: 100, mode: 'crop' as const }];
    const baseInput = {
        width: undefined,
        height: undefined,
        mode: undefined,
        quality: undefined,
        format: undefined,
        fpx: undefined,
        fpy: undefined,
        preset: 'thumb',
        backgroundColor: '#ffffff',
    };

    it('drops backgroundColor when permittedBackgroundColors is omitted', () => {
        const strategy = new PresetOnlyStrategy({ defaultPreset: 'thumb' });
        const result = strategy.getImageTransformParameters({
            input: baseInput,
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBeUndefined();
    });

    it('allows any backgroundColor when set to "any"', () => {
        const strategy = new PresetOnlyStrategy({
            defaultPreset: 'thumb',
            permittedBackgroundColors: 'any',
        });
        const result = strategy.getImageTransformParameters({
            input: baseInput,
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBe('#ffffff');
    });

    it('allows a whitelisted backgroundColor', () => {
        const strategy = new PresetOnlyStrategy({
            defaultPreset: 'thumb',
            permittedBackgroundColors: ['#ffffff', '#000000'],
        });
        const result = strategy.getImageTransformParameters({
            input: baseInput,
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBe('#ffffff');
    });

    it('drops a non-whitelisted backgroundColor', () => {
        const strategy = new PresetOnlyStrategy({
            defaultPreset: 'thumb',
            permittedBackgroundColors: ['#000000'],
        });
        const result = strategy.getImageTransformParameters({
            input: baseInput,
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBeUndefined();
    });

    it('whitelist comparison is case-insensitive', () => {
        const strategy = new PresetOnlyStrategy({
            defaultPreset: 'thumb',
            permittedBackgroundColors: ['#FFFFFF'],
        });
        const result = strategy.getImageTransformParameters({
            input: { ...baseInput, backgroundColor: '#ffffff' },
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBe('#ffffff');
    });

    it('whitelist comparison is case-insensitive with # prefix', () => {
        const strategy = new PresetOnlyStrategy({
            defaultPreset: 'thumb',
            permittedBackgroundColors: ['#ffffff'],
        });
        const result = strategy.getImageTransformParameters({
            input: { ...baseInput, backgroundColor: '#ffffff' },
            availablePresets: presets,
            req: {} as any,
        });
        expect(result.backgroundColor).toBe('#ffffff');
    });
});
