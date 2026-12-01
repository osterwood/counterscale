import {
    dateAndHour,
    generateEmptyRowsOverInterval,
    intervalToSql,
} from "./query";
import { DEFAULT_EVENTS_DATASET_NAME, EventColumnMappings } from "./events";

import { SearchFilters } from "~/lib/types";

import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";

dayjs.extend(utc);
dayjs.extend(timezone);

// Dashboard filters that also exist on events. The others (referrer, browser
// version, device model, UTM) are pageview-only and are ignored for events.
const EVENT_FILTERS = ["path", "country", "browserName", "deviceType"] as const;

// Upper limit on distinct payloads read when breaking down an event's data
const MAX_DATA_GROUPS = 1000;

// Most lines drawn on the events graph; the most frequent series are kept
export const MAX_SERIES = 8;

export interface EventsTimeSeries {
    // one series per line: its label and a count per bucket
    series: { label: string; counts: number[] }[];
    // bucket start times, "YYYY-MM-DD HH:mm:ss" UTC
    buckets: string[];
}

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

/** One row of the events archive: an hour's count for one combination of columns. */
export type EventArchiveRow = {
    date: string;
    hour: number; // 0–23, UTC
    count: number;
} & {
    -readonly [K in keyof typeof EventColumnMappings]: string;
};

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

    /**
     * Event counts for every combination of columns, per UTC hour and site,
     * between start (inclusive) and end (exclusive): the nightly archive.
     */
    async getAllEventCountsForAllSites(
        start: Date,
        end: Date,
    ): Promise<EventArchiveRow[]> {
        const columns = Object.entries(EventColumnMappings);
        const format = (date: Date) =>
            dayjs(date).utc().format("YYYY-MM-DD HH:mm:ss");
        const rows = await this.query<
            { hour: string; count: string } & Record<string, string>
        >(`
            SELECT toStartOfInterval(timestamp, INTERVAL '1' HOUR) as hour,
                SUM(_sample_interval) as count,
                ${columns.map(([name, column]) => `${column} as ${name}`).join(", ")}
            FROM ${this.dataset}
            WHERE timestamp >= toDateTime('${format(start)}')
                AND timestamp < toDateTime('${format(end)}')
            GROUP BY hour, ${columns.map(([, column]) => column).join(", ")}
            ORDER BY count DESC`);

        return rows.map((row) => {
            const [date, hour] = dateAndHour(row.hour);
            const record: EventArchiveRow = {
                date,
                hour: Number(hour),
                count: Number(row.count),
            } as EventArchiveRow;
            for (const [name] of columns) {
                record[name as keyof typeof EventColumnMappings] = String(
                    row[name] ?? "",
                );
            }
            return record;
        });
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
     * One event's data, broken down per field: for each field, its values and
     * counts, most frequent first. Fields are ordered by how many events have
     * them.
     */
    async getEventDataBreakdown(
        siteId: string,
        eventName: string,
        interval: string,
        tz?: string,
        filters: SearchFilters = {},
        limit: number = 10,
    ): Promise<EventFieldBreakdown[]> {
        const data = EventColumnMappings.eventData;
        const rows = await this.query<{ data: string; count: string }>(`
            SELECT ${data} as data, SUM(_sample_interval) as count
            FROM ${this.dataset}
            WHERE ${this.whereSql(siteId, interval, tz, filters)}
                AND ${EventColumnMappings.eventName} = ${sqlString(eventName)}
            GROUP BY data
            ORDER BY count DESC
            LIMIT ${MAX_DATA_GROUPS}`);

        return aggregateEventData(rows, limit);
    }

    /**
     * Events over time, one series per line:
     * - no event: one series per event name;
     * - an event: that event's count;
     * - an event and a field: one series per value of that field.
     * Keeps the MAX_SERIES most frequent series.
     */
    async getEventsTimeSeries(
        siteId: string,
        intervalType: "DAY" | "HOUR",
        startDateTime: Date,
        endDateTime: Date,
        tz: string = "Etc/UTC",
        filters: SearchFilters = {},
        event?: string,
        field?: string,
    ): Promise<EventsTimeSeries> {
        // tz is interpolated into SQL; accept only IANA-style zone names
        const zone = /^[A-Za-z0-9_+\-/]+$/.test(tz) ? tz : "Etc/UTC";
        const name = EventColumnMappings.eventName;
        const data = EventColumnMappings.eventData;
        const withData = Boolean(event && field);

        const start = dayjs(startDateTime).tz(zone).utc();
        const end = dayjs(endDateTime).tz(zone).utc();

        const rows = await this.query<{
            count: string;
            bucket: string;
            name: string;
            data?: string;
        }>(`
            SELECT SUM(_sample_interval) as count,
                toStartOfInterval(timestamp, INTERVAL '1' ${intervalType}, '${zone}') as _bucket,
                toDateTime(_bucket, 'Etc/UTC') as bucket,
                ${name} as name${withData ? `,\n                ${data} as data` : ""}
            FROM ${this.dataset}
            WHERE timestamp >= toDateTime('${start.format("YYYY-MM-DD HH:mm:ss")}')
                AND timestamp < toDateTime('${end.format("YYYY-MM-DD HH:mm:ss")}')
                AND ${EventColumnMappings.siteId} = ${sqlString(siteId)}
                ${eventFiltersToSql(filters)}
                ${event ? `AND ${name} = ${sqlString(event)}` : ""}
            GROUP BY _bucket, name${withData ? ", data" : ""}
            ORDER BY _bucket ASC`);

        const buckets = Object.keys(
            generateEmptyRowsOverInterval(
                intervalType,
                startDateTime,
                endDateTime,
                zone,
            ),
        );
        return buildEventSeries(rows, buckets, withData ? field : undefined);
    }
}

/**
 * Turns grouped rows into per-bucket counts for each series. The series label
 * is the event name, or (with a field) that field's value in the event's data.
 */
export function buildEventSeries(
    rows: {
        count: string | number;
        bucket: string;
        name: string;
        data?: string;
    }[],
    buckets: string[],
    field?: string,
): EventsTimeSeries {
    const index = new Map(buckets.map((bucket, i) => [bucket, i]));
    const series = new Map<string, number[]>();

    for (const row of rows) {
        let label = row.name;
        if (field !== undefined) {
            let parsed: Record<string, unknown>;
            try {
                parsed = JSON.parse(row.data || "");
            } catch {
                continue;
            }
            if (!Object.hasOwn(parsed, field)) continue;
            label = String(parsed[field]);
        }

        // same key format as the empty buckets (see getViewsGroupedByInterval)
        const key = dayjs(new Date(row.bucket)).format("YYYY-MM-DD HH:mm:ss");
        const i = index.get(key);
        if (i === undefined) continue;

        const counts = series.get(label) || new Array(buckets.length).fill(0);
        counts[i] += Number(row.count);
        series.set(label, counts);
    }

    const total = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
    return {
        buckets,
        series: [...series.entries()]
            .map(([label, counts]) => ({ label, counts }))
            .sort((a, b) => total(b.counts) - total(a.counts))
            .slice(0, MAX_SERIES),
    };
}

export interface EventFieldBreakdown {
    field: string;
    total: number; // events that have this field
    values: [string, number][];
}

/**
 * Sums counts per value of each field across grouped event payloads. Keeps
 * the top `limit` values of each field.
 */
export function aggregateEventData(
    rows: { data: string; count: string | number }[],
    limit: number = 10,
): EventFieldBreakdown[] {
    const fields = new Map<string, Map<string, number>>();
    const fieldTotals = new Map<string, number>();

    for (const row of rows) {
        if (!row.data) continue;

        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(row.data);
        } catch {
            continue;
        }

        const count = Number(row.count);
        for (const [field, value] of Object.entries(parsed)) {
            const values = fields.get(field) || new Map<string, number>();
            const label = String(value);
            values.set(label, (values.get(label) || 0) + count);
            fields.set(field, values);
            fieldTotals.set(field, (fieldTotals.get(field) || 0) + count);
        }
    }

    return [...fields.entries()]
        .sort(
            ([a], [b]) =>
                (fieldTotals.get(b) || 0) - (fieldTotals.get(a) || 0) ||
                (a < b ? -1 : 1),
        )
        .map(([field, values]) => ({
            field,
            total: fieldTotals.get(field) || 0,
            values: [...values.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, limit),
        }));
}
