import {
    afterEach,
    beforeEach,
    describe,
    expect,
    test,
    vi,
    Mock,
} from "vitest";

import {
    EventsEngineAPI,
    MAX_SERIES,
    aggregateEventData,
    buildEventSeries,
    eventFiltersToSql,
    sqlString,
    unsupportedEventFilters,
} from "../eventsQuery";

function fetchResponse(data: unknown[]) {
    return { ok: true, json: async () => ({ data }) };
}

describe("sqlString", () => {
    test("quotes a plain value", () => {
        expect(sqlString("download")).toBe("'download'");
    });

    test("escapes quotes and backslashes", () => {
        expect(sqlString("it's")).toBe("'it\\'s'");
        expect(sqlString("a\\' OR 1=1 --")).toBe("'a\\\\\\' OR 1=1 --'");
    });
});

describe("event filters", () => {
    test("applies the filters events have", () => {
        expect(
            eventFiltersToSql({ path: "/x", country: "US", referrer: "r" }),
        ).toBe("AND blob2 = '/x' AND blob3 = 'US'");
    });

    test("lists the active filters events don't have", () => {
        expect(
            unsupportedEventFilters({
                path: "/x",
                referrer: "r",
                utmSource: "s",
            }),
        ).toEqual(["referrer", "utmSource"]);
        expect(unsupportedEventFilters()).toEqual([]);
    });
});

describe("aggregateEventData", () => {
    test("counts each field's values separately, across payloads", () => {
        expect(
            aggregateEventData([
                { data: '{"file":"a.pdf","kind":"datasheet"}', count: "5" },
                { data: '{"file":"b.pdf","kind":"datasheet"}', count: "2" },
                { data: '{"file":"c.step"}', count: "4" },
                { data: "", count: "9" },
                { data: "not json", count: "1" },
            ]),
        ).toEqual([
            {
                field: "file",
                total: 11,
                values: [
                    ["a.pdf", 5],
                    ["c.step", 4],
                    ["b.pdf", 2],
                ],
            },
            { field: "kind", total: 7, values: [["datasheet", 7]] },
        ]);
    });

    test("keeps the top values of each field", () => {
        const rows = Array.from({ length: 5 }, (_, i) => ({
            data: JSON.stringify({ n: i }),
            count: String(10 - i),
        }));
        expect(aggregateEventData(rows, 2)).toEqual([
            {
                field: "n",
                total: 40,
                values: [
                    ["0", 10],
                    ["1", 9],
                ],
            },
        ]);
    });
});

describe("buildEventSeries", () => {
    const buckets = ["2026-11-01 00:00:00", "2026-11-02 00:00:00"];

    test("one series per event name, most frequent first", () => {
        expect(
            buildEventSeries(
                [
                    { bucket: "2026-11-01 00:00:00", name: "buy", count: "1" },
                    {
                        bucket: "2026-11-01 00:00:00",
                        name: "download",
                        count: "3",
                    },
                    {
                        bucket: "2026-11-02 00:00:00",
                        name: "download",
                        count: "2",
                    },
                ],
                buckets,
            ),
        ).toEqual({
            buckets,
            series: [
                { label: "download", counts: [3, 2] },
                { label: "buy", counts: [1, 0] },
            ],
        });
    });

    test("with a field, one series per value; events without it are skipped", () => {
        expect(
            buildEventSeries(
                [
                    {
                        bucket: "2026-11-01 00:00:00",
                        name: "download",
                        data: '{"file":"a.pdf","kind":"datasheet"}',
                        count: "2",
                    },
                    {
                        bucket: "2026-11-02 00:00:00",
                        name: "download",
                        data: '{"file":"b.pdf","kind":"datasheet"}',
                        count: "1",
                    },
                    {
                        bucket: "2026-11-02 00:00:00",
                        name: "download",
                        data: '{"kind":"step"}',
                        count: "5",
                    },
                ],
                buckets,
                "file",
            ).series,
        ).toEqual([
            { label: "a.pdf", counts: [2, 0] },
            { label: "b.pdf", counts: [0, 1] },
        ]);
    });

    test("keeps at most MAX_SERIES lines", () => {
        const rows = Array.from({ length: MAX_SERIES + 3 }, (_, i) => ({
            bucket: "2026-11-01 00:00:00",
            name: `e${i}`,
            count: String(100 - i),
        }));
        const { series } = buildEventSeries(rows, buckets);
        expect(series).toHaveLength(MAX_SERIES);
        expect(series[0].label).toBe("e0");
    });
});

describe("EventsEngineAPI", () => {
    let fetch: Mock;

    beforeEach(() => {
        fetch = global.fetch = vi.fn();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    test("rejects an invalid dataset name", () => {
        expect(() => new EventsEngineAPI("a", "t", "bad name")).toThrow();
    });

    test("getCountByEventName queries the events dataset and pages results", async () => {
        fetch.mockResolvedValueOnce(
            fetchResponse(
                Array.from({ length: 12 }, (_, i) => ({
                    name: `e${i}`,
                    count: String(100 - i),
                })),
            ),
        );

        const api = new EventsEngineAPI("account", "token");
        const result = await api.getCountByEventName(
            "info",
            "7d",
            "UTC",
            {},
            2,
        );

        expect(result).toEqual([
            ["e10", 90],
            ["e11", 89],
        ]);

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain("FROM eventsDataset");
        expect(query).toContain("blob6 = 'info'");
        expect(query).toContain("GROUP BY name");
        expect(query).toContain("LIMIT 20");
    });

    test("getEventDataBreakdown filters by event name, escaped", async () => {
        fetch.mockResolvedValueOnce(
            fetchResponse([{ data: '{"file":"a.pdf"}', count: "3" }]),
        );

        const api = new EventsEngineAPI("account", "token", "customEvents");
        const result = await api.getEventDataBreakdown(
            "info",
            "it's",
            "30d",
            "UTC",
            { country: "US" },
        );

        expect(result).toEqual([
            { field: "file", total: 3, values: [["a.pdf", 3]] },
        ]);

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain("FROM customEvents");
        expect(query).toContain("blob7 = 'it\\'s'");
        expect(query).toContain("blob3 = 'US'");
    });

    test("throws when the query fails", async () => {
        fetch.mockResolvedValueOnce({ ok: false, statusText: "Bad Request" });

        const api = new EventsEngineAPI("account", "token");
        await expect(api.getCountByEventName("info", "7d")).rejects.toThrow(
            "Bad Request",
        );
    });

    test("getEventsTimeSeries queries one event's field per bucket", async () => {
        const fetch = (global.fetch = vi.fn());
        fetch.mockResolvedValueOnce(fetchResponse([]));

        const api = new EventsEngineAPI("account", "token");
        await api.getEventsTimeSeries(
            "info",
            "DAY",
            new Date("2026-11-01T00:00:00Z"),
            new Date("2026-11-03T00:00:00Z"),
            "America/New_York",
            {},
            "download",
            "file",
        );

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain(
            "INTERVAL '1' DAY, 'America/New_York') as _bucket",
        );
        expect(query).toContain("blob7 = 'download'");
        expect(query).toContain("GROUP BY _bucket, name, data");
    });

    test("getEventsTimeSeries rejects an unsafe time zone", async () => {
        const fetch = (global.fetch = vi.fn());
        fetch.mockResolvedValueOnce(fetchResponse([]));

        const api = new EventsEngineAPI("account", "token");
        await api.getEventsTimeSeries(
            "info",
            "HOUR",
            new Date("2026-11-01T00:00:00Z"),
            new Date("2026-11-01T03:00:00Z"),
            "UTC') OR ('1",
        );

        const query = fetch.mock.calls[0][1].body as string;
        expect(query).toContain("'Etc/UTC') as _bucket");
        expect(query).not.toContain("OR ('1");
    });
});
