import { randomUUID } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { MEDIA_DIR, ensureMediaDir } from '../lib/services/publishing/media-storage';
import {
    MAX_FILES,
    MAX_IMAGE_BYTES,
    MAX_THUMBNAIL_BYTES,
    MAX_VIDEO_BYTES,
    MEDIA_EXTENSIONS,
} from '../lib/services/posts/media-limits';

const EXTENSIONS = MEDIA_EXTENSIONS;

const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => {
            ensureMediaDir().then(() => cb(null, MEDIA_DIR), (err) => cb(err, MEDIA_DIR));
        },
        filename: (_req, file, cb) => cb(null, `${randomUUID()}.${EXTENSIONS[file.mimetype]}`),
    }),
    limits: { fileSize: MAX_VIDEO_BYTES, files: MAX_FILES + 1, fields: 10 },
    fileFilter: (_req, file, cb) => {
        const allowed = file.fieldname === 'thumbnail' ? file.mimetype === 'image/jpeg' : file.mimetype in EXTENSIONS;
        if (!allowed) return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
        cb(null, true);
    },
}).fields([
    { name: 'files', maxCount: MAX_FILES },
    { name: 'thumbnail', maxCount: 1 },
]);

const MULTER_MESSAGES: Record<string, string> = {
    LIMIT_FILE_SIZE: 'A file is too large. Videos can be up to 100 MB.',
    LIMIT_FILE_COUNT: `A post can have up to ${MAX_FILES} files.`,
    LIMIT_UNEXPECTED_FILE: 'Only JPEG images and MP4 or MOV videos can be posted.',
};

/** Saves the post's media to MEDIA_DIR: up to 10 `files` and one `thumbnail`. */
export default function uploadPostMedia(req: Request, res: Response, next: NextFunction) {
    upload(req, res, (err: unknown) => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
            return res.status(400).json({ error: MULTER_MESSAGES[err.code] || err.message, code: err.code });
        }
        console.error('Upload failed', err);
        return res.status(500).json({ error: 'Upload failed' });
    });
}

export { MAX_FILES, MAX_IMAGE_BYTES, MAX_THUMBNAIL_BYTES, MAX_VIDEO_BYTES };
