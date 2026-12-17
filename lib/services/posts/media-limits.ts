/** Limits on post media, for uploads and for media fetched from a URL. */

export const MAX_FILES = 10;
// Cloudflare's free plan refuses request bodies over 100 MB.
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_THUMBNAIL_BYTES = 512 * 1024;

// Instagram takes JPEG images only; the browser converts other formats first.
export const MEDIA_EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
};
