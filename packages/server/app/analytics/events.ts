import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";

// Custom events are kept in their own Analytics Engine dataset, so the
// pageview queries (and their counts) are unaffected by them.

export const DEFAULT_EVENTS_DATASET_NAME = "eventsDataset";

export const MAX_EVENT_NAME_LENGTH = 64;
export const MAX_EVENT_CATEGORY_LENGTH = 64;
export const MAX_EVENT_DATA_BYTES = 1024;
export const MAX_EVENT_DATA_KEYS = 10;

export const EventColumnMappings = {
    host: "blob1",
    path: "blob2",
    country: "blob3",
    browserName: "blob4",
    deviceType: "blob5",
    siteId: "blob6",
    eventName: "blob7",
    eventCategory: "blob8",
    // JSON object of string, number and boolean values, with sorted keys
    eventData: "blob9",
} as const;

export type EventDataValue = string | number | boolean;

export interface ParsedEvent {
    name: string;
    category: string;
    data: string; // canonical JSON, or "" when there's no data
}

export interface EventDataPoint extends ParsedEvent {
    siteId: string;
    host?: string;
    path?: string;
    country?: string;
    browserName?: string;
    deviceType?: string;
}

/**
 * Reads an event from /collect query params: `en` (name), `ec` (category) and
 * `ed` (JSON object). Returns null if the event is invalid and should be dropped.
 */
export function parseEvent(params: {
    [key: string]: string | undefined;
}): ParsedEvent | null {
    const name = (params.en || "").trim();
    if (name === "" || name.length > MAX_EVENT_NAME_LENGTH) {
        return null;
    }

    const category = (params.ec || "").trim();
    if (category.length > MAX_EVENT_CATEGORY_LENGTH) {
        return null;
    }

    let data = "";
    if (params.ed) {
        const canonical = canonicalEventData(params.ed);
        if (canonical === null) {
            return null;
        }
        data = canonical;
    }

    return { name, category, data };
}

/**
 * Validates event data (a flat JSON object of strings, numbers and booleans,
 * at most MAX_EVENT_DATA_KEYS keys and MAX_EVENT_DATA_BYTES bytes) and returns
 * it with sorted keys, so identical payloads group together in queries.
 * Returns null if it isn't valid; "" if it's an empty object.
 */
export function canonicalEventData(raw: string): string | null {
    if (new TextEncoder().encode(raw).length > MAX_EVENT_DATA_BYTES) {
        return null;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
    ) {
        return null;
    }

    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length > MAX_EVENT_DATA_KEYS) {
        return null;
    }

    for (const [, value] of entries) {
        if (
            typeof value !== "string" &&
            typeof value !== "boolean" &&
            !(typeof value === "number" && Number.isFinite(value))
        ) {
            return null;
        }
    }

    if (entries.length === 0) {
        return "";
    }

    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return JSON.stringify(Object.fromEntries(entries));
}

export function writeEventDataPoint(
    eventsDataset: AnalyticsEngineDataset | undefined,
    event: EventDataPoint,
) {
    const datapoint = {
        indexes: [event.siteId],
        blobs: [
            event.host || "", // blob1
            event.path || "", // blob2
            event.country || "", // blob3
            event.browserName || "", // blob4
            event.deviceType || "", // blob5
            event.siteId, // blob6
            event.name, // blob7
            event.category, // blob8
            event.data, // blob9
        ],
    };

    if (!eventsDataset) {
        // no-op
        console.log("Can't save event: events dataset unavailable");
        console.dir(datapoint, { depth: null });
        return;
    }

    eventsDataset.writeDataPoint(datapoint);
}
