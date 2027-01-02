import { Logger } from '@vendure/core';
import sharp, { FormatEnum, Metadata, Region, ResizeOptions } from 'sharp';

import { ImageTransformParameters } from './config/image-transform-strategy';
import { loggerCtx } from './constants';
import { ImageTransformFormat } from './types';

export type Dimensions = { w: number; h: number };
export type Point = { x: number; y: number };

/**
 * Applies transforms to the given image according to the query params passed.
 */
export async function transformImage(
    originalImage: Buffer,
    parameters: ImageTransformParameters,
): Promise<sharp.Sharp> {
    const { width, height, mode, format } = parameters;
    const animated = shouldKeepAnimation(await sharp(originalImage).metadata(), format);
    const options: ResizeOptions = {};
    if (mode === 'crop') {
        // Sharp throws when a crop strategy is used on an animated image, so
        // those are cropped around the center instead.
        if (!animated) {
            options.position = sharp.strategy.entropy;
        }
    } else {
        options.fit = 'inside';
    }

    const image = sharp(originalImage, { animated }).rotate();

    // Merge alpha transparency channel with the specified background color
    if (parameters.backgroundColor) {
        image.flatten({ background: parameters.backgroundColor });
    }

    try {
        await applyFormat(image, parameters.format, parameters.quality);
    } catch (e: any) {
        Logger.error(e.message, loggerCtx, e.stack);
    }
    if (parameters.fpx && parameters.fpy && width && height && mode === 'crop') {
        const metadata = await image.metadata();
        // The `height` of an animated image is that of all its frames stacked together
        const frameHeight = metadata.pageHeight ?? metadata.height;
        if (metadata.width && frameHeight) {
            const xCenter = parameters.fpx * metadata.width;
            const yCenter = parameters.fpy * frameHeight;
            const {
                width: resizedWidth,
                height: resizedHeight,
                region,
            } = resizeToFocalPoint(
                { w: metadata.width, h: frameHeight },
                { w: width, h: height },
                { x: xCenter, y: yCenter },
            );
            return image.resize(resizedWidth, resizedHeight).extract(region);
        }
    }

    return image.resize(width, height, options);
}

const ANIMATED_FORMATS: ReadonlyArray<string | undefined> = ['gif', 'webp'];

/**
 * The default `limitInputPixels` of sharp, which applies to all loaded frames together.
 */
const MAX_INPUT_PIXELS = 0x3fff * 0x3fff;

/**
 * Whether to process every frame of the image, rather than only the first one. The output
 * format defaults to that of the input. The input format matters too, because the pages of
 * e.g. a TIFF are not frames of an animation.
 *
 * Animations which sharp cannot process correctly are reduced to their first frame: it
 * refuses those above its pixel limit, and an EXIF orientation makes it either throw or
 * reverse the order of the frames.
 */
export function shouldKeepAnimation(metadata: Metadata, outputFormat?: ImageTransformFormat): boolean {
    const { pages = 1, orientation = 1, width, height } = metadata;
    return (
        pages > 1 &&
        ANIMATED_FORMATS.includes(metadata.format) &&
        ANIMATED_FORMATS.includes(outputFormat ?? metadata.format) &&
        orientation === 1 &&
        width * height * pages <= MAX_INPUT_PIXELS
    );
}

async function applyFormat(
    image: sharp.Sharp,
    format: ImageTransformFormat | undefined,
    quality: number | undefined,
) {
    switch (format) {
        case 'jpg':
        case 'jpeg':
            return image.jpeg({ quality });
        case 'png':
            return image.png();
        case 'webp':
            return image.webp({ quality });
        case 'avif':
            return image.avif({ quality });
        default: {
            if (quality) {
                // If a quality has been specified but no format, we need to determine the format from the image
                // and apply the quality to that format.
                const metadata = await image.metadata();
                if (isImageTransformFormat(metadata.format)) {
                    return applyFormat(image, metadata.format, quality);
                }
            }
            return image;
        }
    }
}

/**
 * The formats `applyFormat` can re-encode into when a request sets a quality but
 * no format. Values are what `metadata.format` reports for the detected input
 * container.
 *
 * This set is narrower than {@link ImageTransformFormat}, which lists the formats
 * a caller may request. `jpg` and `avif` are valid requests that
 * `metadata.format` never returns: sharp reports `jpeg` for both JPEG spellings,
 * and reports AVIF as `heif`.
 */
const REENCODABLE_INPUT_FORMATS = ['jpeg', 'webp'] as const satisfies ReadonlyArray<keyof FormatEnum>;

function isImageTransformFormat(
    input: keyof FormatEnum | undefined,
): input is (typeof REENCODABLE_INPUT_FORMATS)[number] {
    return !!input && (REENCODABLE_INPUT_FORMATS as readonly string[]).includes(input);
}

/**
 * Resize an image but keep it centered on the focal point.
 * Based on the method outlined in https://github.com/lovell/sharp/issues/1198#issuecomment-384591756
 */
export function resizeToFocalPoint(
    original: Dimensions,
    target: Dimensions,
    focalPoint: Point,
): { width: number; height: number; region: Region } {
    const { width, height, factor } = getIntermediateDimensions(original, target);
    const region = getExtractionRegion(factor, focalPoint, target, { w: width, h: height });
    return { width, height, region };
}

/**
 * Calculates the dimensions of the intermediate (resized) image.
 */
function getIntermediateDimensions(
    original: Dimensions,
    target: Dimensions,
): { width: number; height: number; factor: number } {
    const hRatio = original.h / target.h;
    const wRatio = original.w / target.w;

    let factor: number;
    let width: number;
    let height: number;

    if (hRatio < wRatio) {
        factor = hRatio;
        height = Math.round(target.h);
        width = Math.round(original.w / factor);
    } else {
        factor = wRatio;
        width = Math.round(target.w);
        height = Math.round(original.h / factor);
    }
    return { width, height, factor };
}

/**
 * Calculates the Region to extract from the intermediate image.
 */
function getExtractionRegion(
    factor: number,
    focalPoint: Point,
    target: Dimensions,
    intermediate: Dimensions,
): Region {
    const newXCenter = focalPoint.x / factor;
    const newYCenter = focalPoint.y / factor;
    const region: Region = {
        left: 0,
        top: 0,
        width: target.w,
        height: target.h,
    };

    if (intermediate.h < intermediate.w) {
        region.left = clamp(0, intermediate.w - target.w, Math.round(newXCenter - target.w / 2));
    } else {
        region.top = clamp(0, intermediate.h - target.h, Math.round(newYCenter - target.h / 2));
    }
    return region;
}

/**
 * Limit the input value to the specified min and max values.
 */
function clamp(min: number, max: number, input: number) {
    return Math.min(Math.max(min, input), max);
}
