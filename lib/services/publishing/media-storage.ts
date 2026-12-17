import fs from "fs/promises";
import path from "path";
import prisma from "../../../config/prisma";

/*
 * Media for posts is stored on the server's disk, in MEDIA_DIR, and served
 * publicly at /uploads/<file> (see app.ts). Instagram's Content Publishing API
 * doesn't take uploads: it downloads each file from a public URL, so
 * PUBLIC_MEDIA_BASE_URL must be the address Instagram can reach, e.g.
 * https://api.ezzzdm.org/uploads. File names are random, so nobody can guess them.
 *
 * Media files are deleted once their post is published. Thumbnails are kept.
 */

export const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(process.cwd(), "media"));

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Files of failed posts are kept this long, so the post can be retried.
const KEEP_FAILED_MS = 7 * DAY_MS;
// A file no post refers to (an upload whose request failed) is deleted after this.
const KEEP_ORPHAN_MS = DAY_MS;
const SWEEP_INTERVAL_MS = 12 * HOUR_MS;
const SWEEP_FIRST_RUN_DELAY_MS = 5 * 60 * 1000;

export type PostItem = { kind: "IMAGE" | "VIDEO"; file: string };

export async function ensureMediaDir(): Promise<void> {
    await fs.mkdir(MEDIA_DIR, { recursive: true });
}

/** The URL Instagram downloads `file` from. Throws when the base URL isn't configured. */
export function publicMediaUrl(file: string): string {
    const base = process.env.PUBLIC_MEDIA_BASE_URL;
    if (!base) throw new Error("PUBLIC_MEDIA_BASE_URL is not set, so Instagram can't download the media");
    return `${base.replace(/\/+$/, "")}/${encodeURIComponent(file)}`;
}

/** Only names this server made (no folders), so a stored name can't point outside MEDIA_DIR. */
function safePath(file: string): string | null {
    if (!/^[A-Za-z0-9_-]+\.(jpg|mp4|mov)$/.test(file)) return null;
    return path.join(MEDIA_DIR, file);
}

export async function mediaFilesExist(files: string[]): Promise<boolean> {
    for (const file of files) {
        const full = safePath(file);
        if (!full) return false;
        try {
            await fs.access(full);
        } catch {
            return false;
        }
    }
    return true;
}

/** Delete files; a file that is already gone is not an error. */
export async function deleteMediaFiles(files: Array<string | null | undefined>): Promise<void> {
    await Promise.all(
        files.map(async (file) => {
            const full = file ? safePath(file) : null;
            if (!full) return;
            await fs.rm(full, { force: true }).catch((err) => console.error("Failed to delete media", file, err));
        })
    );
}

export function itemsOf(items: unknown): PostItem[] {
    return Array.isArray(items) ? (items as PostItem[]) : [];
}

/**
 * Delete media no post still needs: files of failed posts older than
 * KEEP_FAILED_MS, and files no post refers to that are older than
 * KEEP_ORPHAN_MS. Files of scheduled, pending and processing posts and all thumbnails
 * are kept.
 */
export async function sweepMedia(): Promise<void> {
    let names: string[];
    try {
        names = await fs.readdir(MEDIA_DIR);
    } catch {
        return; // no media yet
    }

    const posts = await prisma.post.findMany({
        select: { status: true, items: true, thumbnailFile: true, updatedAt: true },
    });
    const keep = new Set<string>();
    const failedCutoff = Date.now() - KEEP_FAILED_MS;
    for (const post of posts) {
        if (post.thumbnailFile) keep.add(post.thumbnailFile);
        const keepItems =
            post.status === "SCHEDULED" ||
            post.status === "PENDING" ||
            post.status === "PROCESSING" ||
            (post.status === "FAILED" && post.updatedAt.getTime() > failedCutoff);
        if (keepItems) for (const item of itemsOf(post.items)) keep.add(item.file);
    }

    const orphanCutoff = Date.now() - KEEP_ORPHAN_MS;
    let deleted = 0;
    for (const name of names) {
        if (keep.has(name)) continue;
        const full = safePath(name);
        if (!full) continue;
        try {
            const stat = await fs.stat(full);
            if (stat.mtimeMs > orphanCutoff) continue;
            await fs.rm(full, { force: true });
            deleted++;
        } catch (err) {
            console.error("Media sweep failed for", name, err);
        }
    }
    if (deleted) console.log(`Media sweep deleted ${deleted} file(s)`);
}

export function startMediaSweepJob(): void {
    const run = () => sweepMedia().catch((err) => console.error("Media sweep failed", err));
    // unref: the timers alone must not keep the process alive.
    setTimeout(run, SWEEP_FIRST_RUN_DELAY_MS).unref();
    setInterval(run, SWEEP_INTERVAL_MS).unref();
}
