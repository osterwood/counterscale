import { intervalToSql } from "./query";
import { DEFAULT_EVENTS_DATASET_NAME, EventColumnMappings } from "./events";

import { SearchFilters } from "~/lib/types";

// Dashboard filters that also exist on events. The others (referrer, browser
// version, device model, UTM) are pageview-only and are ignored for events.
const EVENT_FILTERS = ["path", "country", "browserName", "deviceType"] as const;

// Upper limit on distinct payloads read when breaking down an event's data
const MAX_DATA_GROUPS = 1000;

/**
 * Quotes a value as an Analytics Engine SQL string literal. The SQL API has no
 * parameterized queries, and event names and data come from visitors.
 */
export function sqlString(value: string): string {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export function eventFiltersToSql(filters: SearchFilters): string {
    return EVENT_FILTERS.filter((filter) =>
        Object.hasOwnProperty.call(filters, filter),
    )
        .map(
            (filter) =>
                `AND ${EventColumnMappings[filter]} = ${sqlString(filters[filter] as string)}`,
        )
        .join(" ");
}

/** Active dashboard filters that don't apply to events. */
export function unsupportedEventFilters(filters: SearchFilters = {}): string[] {
    return Object.keys(filters).filter(
        (filter) =>
            !(EVENT_FILTERS as readonly string[]).includes(filter) &&
            filters[filter as keyof SearchFilters] !== undefined,
    );
}

interface QueryResult<Row> {
    data: Row[];
}

export class EventsEngineAPI {
    dataset: string;
    defaultUrl: string;
    defaultHeaders: Record<string, string>;

    constructor(cfAccountId: string, cfApiToken: string, dataset?: string) {
        const resolved = dataset || DEFAULT_EVENTS_DATASET_NAME;
        if (!/^[A-Za-z0-9_]+$/.test(resolved)) {
            throw new Error(
                `Invalid Analytics Engine dataset name: ${resolved}`,
            );
        }
        this.dataset = resolved;
        this.defaultUrl = `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/analytics_engine/sql`;
        this.defaultHeaders = {
            "content-type": "application/json;charset=UTF-8",
            "X-Source": "Cloudflare-Workers",
            Authorization: `Bearer ${cfApiToken}`,
        };
    }

    async query<Row>(query: string): Promise<Row[]> {
        const response = await fetch(this.defaultUrl, {
            method: "POST",
            body: query,
            headers: this.defaultHeaders,
        });
        if (!response.ok) {
            throw new Error(response.statusText);
        }
        return ((await response.json()) as QueryResult<Row>).data;
    }

    private whereSql(
        siteId: string,
        interval: string,
        tz: string | undefined,
        filters: SearchFilters,
    ) {
        const { startIntervalSql, endIntervalSql } = intervalToSql(
            interval,
            tz,
        );
        return `timestamp >= ${startIntervalSql} AND timestamp < ${endIntervalSql}
                AND ${EventColumnMappings.siteId} = ${sqlString(siteId)}
                ${eventFiltersToSql(filters)}`;
    }

    /** [eventName, count] for the page of event names, most frequent first. */
    async getCountByEventName(
        siteId: string,
        interval: string,
        tz?: string,
        filters: SearchFilters = {},
        page: number = 1,
        limit: number = 10,
    ): Promise<[string, number][]> {
        const name = EventColumnMappings.eventName;
        const rows = await this.query<{ name: string; count: string }>(`
            SELECT ${name} as name, SUM(_sample_interval) as count
            FROM ${this.dataset}
            WHERE ${this.whereSql(siteId, interval, tz, filters)}
            GROUP BY name
            ORDER BY count DESC
            LIMIT ${limit * page}`);

        // CF AE doesn't support OFFSET, so select up to LIMIT and slice the page
        return rows
            .slice(limit * (page - 1), limit * page)
            .map((row) => [row.name, Number(row.count)]);
    }

    /**
     * ["key: value", count] for one event's data, most frequent first. Each
     * key/value pair is counted separately, across all of the event's payloads.
     */
    async getEventDataBreakdown(
        siteId: string,
        eventName: string,
        interval: string,
        tz?: string,
        filters: SearchFilters = {},
        limit: number = 10,
    ): Promise<[string, number][]> {
        const data = EventColumnMappings.eventData;
        const rows = await this.query<{ data: string; count: string }>(`
            SELECT ${data} as data, SUM(_sample_interval) as count
            FROM ${this.dataset}
            WHERE ${this.whereSql(siteId, interval, tz, filters)}
                AND ${EventColumnMappings.eventName} = ${sqlString(eventName)}
            GROUP BY data
            ORDER BY count DESC
            LIMIT ${MAX_DATA_GROUPS}`);

        return aggregateEventData(rows).slice(0, limit);
    }
}

/** Sums counts per "key: value" pair across grouped event payloads. */
export function aggregateEventData(
    rows: { data: string; count: string | number }[],
): [string, number][] {
    const totals = new Map<string, number>();
    for (const row of rows) {
        if (!row.data) continue;

        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(row.data);
        } catch {
            continue;
        }

        for (const [key, value] of Object.entries(parsed)) {
            const label = `${key}: ${String(value)}`;
            totals.set(label, (totals.get(label) || 0) + Number(row.count));
        }
    }

    return [...totals.entries()].sort((a, b) => b[1] - a[1]);
}
