import axios from "axios";

/*
 * Instagram Content Publishing API (Instagram API with Instagram Login).
 * Publishing is two steps: create a media container from a public URL, which
 * Instagram downloads and processes, then publish the container once it is
 * FINISHED. A carousel is a container of up to 10 child containers.
 * Limit: 100 API-published posts per account per 24 hours (a carousel counts once).
 */

const GRAPH = "https://graph.instagram.com/v25.0";
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 5_000;
const CONTAINER_TIMEOUT_MS = 10 * 60 * 1000;

type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";

function auth(accessToken: string) {
    return {
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        timeout: REQUEST_TIMEOUT_MS,
    };
}

async function createContainer(igUserId: string, accessToken: string, body: Record<string, unknown>) {
    const { data } = await axios.post(`${GRAPH}/${igUserId}/media`, body, auth(accessToken));
    if (!data?.id) throw new Error("Instagram did not return a media container id");
    return String(data.id);
}

/** Posts published through the API in the last 24 hours, and the allowance. */
export async function getPublishingLimit(igUserId: string, accessToken: string) {
    const { data } = await axios.get(`${GRAPH}/${igUserId}/content_publishing_limit`, {
        ...auth(accessToken),
        params: { fields: "quota_usage,config" },
    });
    const row = Array.isArray(data?.data) ? data.data[0] : undefined;
    return {
        used: Number(row?.quota_usage ?? 0),
        total: Number(row?.config?.quota_total ?? 100),
    };
}

export function createImageContainer(
    igUserId: string,
    accessToken: string,
    imageUrl: string,
    opts: { caption?: string | null } | { isCarouselItem: true }
) {
    return createContainer(igUserId, accessToken, {
        image_url: imageUrl,
        ...("isCarouselItem" in opts ? { is_carousel_item: true } : opts.caption ? { caption: opts.caption } : {}),
    });
}

export function createVideoContainer(
    igUserId: string,
    accessToken: string,
    videoUrl: string,
    opts: { caption?: string | null; shareToFeed: boolean } | { isCarouselItem: true }
) {
    if ("isCarouselItem" in opts) {
        return createContainer(igUserId, accessToken, {
            media_type: "VIDEO",
            video_url: videoUrl,
            is_carousel_item: true,
        });
    }
    return createContainer(igUserId, accessToken, {
        media_type: "REELS",
        video_url: videoUrl,
        share_to_feed: opts.shareToFeed,
        ...(opts.caption ? { caption: opts.caption } : {}),
    });
}

export function createCarouselContainer(
    igUserId: string,
    accessToken: string,
    childIds: string[],
    caption?: string | null
) {
    return createContainer(igUserId, accessToken, {
        media_type: "CAROUSEL",
        children: childIds.join(","),
        ...(caption ? { caption } : {}),
    });
}

export async function getContainerStatus(containerId: string, accessToken: string) {
    const { data } = await axios.get(`${GRAPH}/${containerId}`, {
        ...auth(accessToken),
        params: { fields: "status_code,status" },
    });
    return { code: data?.status_code as ContainerStatus, detail: data?.status as string | undefined };
}

/**
 * Wait until Instagram has processed a container. Images are usually ready at
 * once; videos take from seconds to minutes.
 */
export async function waitForContainer(containerId: string, accessToken: string): Promise<void> {
    const deadline = Date.now() + CONTAINER_TIMEOUT_MS;
    for (;;) {
        const { code, detail } = await getContainerStatus(containerId, accessToken);
        if (code === "FINISHED") return;
        if (code === "ERROR" || code === "EXPIRED") {
            throw new Error(`Instagram couldn't process the media (${code}${detail ? `: ${detail}` : ""})`);
        }
        if (code === "PUBLISHED") return;
        if (Date.now() > deadline) throw new Error("Instagram took too long to process the media");
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
}

/** Publish a FINISHED container. Returns the new media's id and its permalink. */
export async function publishContainer(igUserId: string, accessToken: string, containerId: string) {
    const { data } = await axios.post(
        `${GRAPH}/${igUserId}/media_publish`,
        { creation_id: containerId },
        auth(accessToken)
    );
    const mediaId = String(data?.id || "");
    if (!mediaId) throw new Error("Instagram did not return the published media id");
    return { mediaId, permalink: await getPermalink(mediaId, accessToken) };
}

/** The post's link on Instagram. A failed lookup isn't an error: the post is already live. */
export async function getPermalink(mediaId: string, accessToken: string): Promise<string | null> {
    try {
        const { data } = await axios.get(`${GRAPH}/${mediaId}`, {
            ...auth(accessToken),
            params: { fields: "permalink" },
        });
        return data?.permalink ?? null;
    } catch {
        return null;
    }
}
