import {
    afterEach,
    beforeEach,
    describe,
    expect,
    test,
    vi,
    type Mock,
} from "vitest";
import { tableFromIPC, tableToIPC } from "apache-arrow";

import {
    extractAsArrow,
    extractEventsAsArrow,
    previousUtcDay,
    recordsToTable,
} from "../arrow";

describe("recordsToTable", () => {
    test("round-trips mixed string/number columns through Arrow IPC", () => {
        const records = [
            {
                date: "2026-05-11",
                siteId: "site-a",
                views: 12,
                visitors: 7,
                bounces: 3,
                path: "/",
                country: "US",
            },
            {
                date: "2026-05-11",
                siteId: "site-a",
                views: 5,
                visitors: 4,
                bounces: 0,
                path: "/docs",
                country: "TW",
            },
        ];

        const table = recordsToTable(records);
        const buf = new Uint8Array(tableToIPC(table, "file"));
        const decoded = tableFromIPC(buf);

        expect(decoded.numRows).toBe(2);
        expect(decoded.schema.fields.map((f) => f.name)).toEqual([
            "date",
            "siteId",
            "views",
            "visitors",
            "bounces",
            "path",
            "country",
        ]);

        const rows = decoded.toArray().map((r: unknown) => {
            const row = r as Record<string, unknown>;
            return {
                date: String(row.date),
                siteId: String(row.siteId),
                views: Number(row.views),
                visitors: Number(row.visitors),
                bounces: Number(row.bounces),
                path: String(row.path),
                country: String(row.country),
            };
        });
        expect(rows).toEqual(records);
    });

    test("round-trips null/undefined values as null", () => {
        const records = [
            { a: "x", b: 1 },
            { a: null, b: null },
            { a: undefined, b: undefined },
        ];
        const table = recordsToTable(records);
        const buf = new Uint8Array(tableToIPC(table, "file"));
        const decoded = tableFromIPC(buf);
        const rows = decoded.toArray().map((row: unknown) => {
            const values = row as Record<string, unknown>;
            return { a: values.a, b: values.b };
        });

        expect(rows).toEqual([
            { a: "x", b: 1 },
            { a: null, b: null },
            { a: null, b: null },
        ]);
    });

    test("only allocates validity bitmaps for columns with nulls", () => {
        const table = recordsToTable([
            { nullable: null, complete: "x" },
            { nullable: "value", complete: "y" },
        ]);
        const batch = table.batches[0];
        const nullable = batch.getChild("nullable")?.data[0];
        const complete = batch.getChild("complete")?.data[0];

        expect(nullable?.nullCount).toBe(1);
        expect(nullable?.nullBitmap.byteLength).toBe(8);
        expect(complete?.nullCount).toBe(0);
        expect(complete?.nullBitmap.byteLength).toBe(0);
    });

    test("returns empty table for empty input", () => {
        const table = recordsToTable([]);
        expect(table.numRows).toBe(0);
    });

    test("does not invoke `new Function()` (CF Workers codegen ban)", () => {
        // Cloudflare Workers' runtime forbids `new Function(...)` and `eval`.
        // apache-arrow's Builder path (used by tableFromJSON / vectorFromArray)
        // triggers `new Function()` for validity-check codegen — this is the
        // exact regression we are guarding against.
        const realFunction = globalThis.Function;
        let callCount = 0;
        const FunctionProxy = new Proxy(realFunction, {
            construct(target, args) {
                callCount++;
                return Reflect.construct(target, args);
            },
            apply(target, thisArg, args) {
                callCount++;
                return Reflect.apply(target, thisArg, args);
            },
        });

        const records = [
            { date: "2026-05-11", siteId: "s", views: 1, path: "/" },
        ];

        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (globalThis as any).Function = FunctionProxy;
            const table = recordsToTable(records);
            tableToIPC(table, "file");
        } finally {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (globalThis as any).Function = realFunction;
        }

        expect(callCount).toBe(0);
    });
});

describe("previousUtcDay", () => {
    test("is the whole UTC day before now", () => {
        const day = previousUtcDay(new Date("2026-12-01T02:00:00Z"));
        expect(day.date).toBe("2026-11-30");
        expect(day.start.toISOString()).toBe("2026-11-30T00:00:00.000Z");
        expect(day.end.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    });
});

describe("nightly archive", () => {
    const now = new Date("2026-12-01T02:00:00Z");
    const credentials = { accountId: "acct", bearerToken: "token" };
    let put: Mock;
    let bucket: R2Bucket;
    let fetch: Mock;

    function respondWith(data: unknown[]) {
        fetch.mockResolvedValue(
            new Response(JSON.stringify({ data }), { status: 200 }),
        );
    }

    function archived() {
        const [filename, buffer] = put.mock.calls[0];
        const rows = tableFromIPC(buffer as Uint8Array)
            .toArray()
            .map((row: { toJSON(): object }) => row.toJSON());
        return { filename, rows };
    }

    beforeEach(() => {
        put = vi.fn();
        bucket = { put } as unknown as R2Bucket;
        fetch = global.fetch = vi.fn();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    test("pageviews: one row per hour, site and column values", async () => {
        const base = {
            hour: "2026-11-30 14:00:00",
            siteId: "info",
            host: "info.example.com",
            userAgent: "",
            path: "/",
            country: "US",
            referrer: "",
            browserName: "Chrome",
            deviceModel: "",
            browserVersion: "131",
            deviceType: "desktop",
            utmSource: "",
            utmMedium: "",
            utmCampaign: "",
            utmTerm: "",
            utmContent: "",
        };
        // the same page, split by newVisitor and bounce
        respondWith([
            { ...base, count: 5, isVisitor: 1, isBounce: 1 },
            { ...base, count: 3, isVisitor: 0, isBounce: 0 },
            // the same page an hour later is its own row
            {
                ...base,
                hour: "2026-11-30 15:00:00",
                count: 2,
                isVisitor: 0,
                isBounce: 0,
            },
        ]);

        const result = await extractAsArrow(credentials, bucket, now);

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain(
            "timestamp >= toDateTime('2026-11-30 00:00:00')",
        );
        expect(query).toContain(
            "timestamp < toDateTime('2026-12-01 00:00:00')",
        );
        expect(result).toEqual({
            filename: "analytics-2026-11-30.arrow",
            recordCount: 2,
        });
        const { filename, rows } = archived();
        expect(filename).toBe("analytics-2026-11-30.arrow");
        expect(rows).toHaveLength(2);
        expect(rows[1]).toMatchObject({ hour: 15, views: 2 });
        expect(rows[0]).toMatchObject({
            date: "2026-11-30",
            hour: 14,
            siteId: "info",
            path: "/",
            views: 8,
            visitors: 5,
            bounces: 5,
        });
    });

    test("events: a separate file, with a count per combination", async () => {
        respondWith([
            {
                hour: "2026-11-30 09:00:00",
                count: "4",
                host: "info.example.com",
                path: "/hub",
                country: "US",
                browserName: "Firefox",
                deviceType: "desktop",
                siteId: "info",
                eventName: "download",
                eventCategory: "",
                eventData: '{"file":"a.pdf"}',
            },
        ]);

        const result = await extractEventsAsArrow(
            { ...credentials, dataset: "eventsDataset" },
            bucket,
            now,
        );

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain("FROM eventsDataset");
        expect(query).toContain(
            "timestamp < toDateTime('2026-12-01 00:00:00')",
        );
        expect(result).toEqual({
            filename: "events-2026-11-30.arrow",
            recordCount: 1,
        });
        const { filename, rows } = archived();
        expect(filename).toBe("events-2026-11-30.arrow");
        expect(rows[0]).toEqual({
            date: "2026-11-30",
            hour: 9,
            count: 4,
            host: "info.example.com",
            path: "/hub",
            country: "US",
            browserName: "Firefox",
            deviceType: "desktop",
            siteId: "info",
            eventName: "download",
            eventCategory: "",
            eventData: '{"file":"a.pdf"}',
        });
    });

    test("events: an empty day still writes a file", async () => {
        respondWith([]);
        const result = await extractEventsAsArrow(credentials, bucket, now);
        expect(result.recordCount).toBe(0);
        expect(put).toHaveBeenCalledWith(
            "events-2026-11-30.arrow",
            expect.any(Uint8Array),
        );
    });

    test("a failed query rejects without writing", async () => {
        fetch.mockResolvedValue(new Response("", { status: 500 }));
        await expect(
            extractEventsAsArrow(credentials, bucket, now),
        ).rejects.toThrow();
        expect(put).not.toHaveBeenCalled();
    });
});
