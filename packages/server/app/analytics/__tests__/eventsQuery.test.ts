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
    aggregateEventData,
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
    test("counts each key/value pair across payloads", () => {
        expect(
            aggregateEventData([
                { data: '{"file":"a.pdf","kind":"datasheet"}', count: "5" },
                { data: '{"file":"b.pdf","kind":"datasheet"}', count: "2" },
                { data: "", count: "9" },
                { data: "not json", count: "1" },
            ]),
        ).toEqual([
            ["kind: datasheet", 7],
            ["file: a.pdf", 5],
            ["file: b.pdf", 2],
        ]);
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

        expect(result).toEqual([["file: a.pdf", 3]]);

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
});
