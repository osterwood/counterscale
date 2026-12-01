import { describe, expect, test, vi } from "vitest";
import type { AnalyticsEngineDataset } from "@cloudflare/workers-types";

import {
    canonicalEventData,
    parseEvent,
    writeEventDataPoint,
    MAX_EVENT_DATA_BYTES,
} from "../events";

describe("parseEvent", () => {
    test("reads name, category and data", () => {
        expect(
            parseEvent({
                en: "download",
                ec: "engagement",
                ed: '{"file":"datasheet.pdf"}',
            }),
        ).toEqual({
            name: "download",
            category: "engagement",
            data: '{"file":"datasheet.pdf"}',
        });
    });

    test("category and data are optional", () => {
        expect(parseEvent({ en: "signup" })).toEqual({
            name: "signup",
            category: "",
            data: "",
        });
    });

    test("trims the name and category", () => {
        expect(parseEvent({ en: "  click ", ec: " nav " })).toMatchObject({
            name: "click",
            category: "nav",
        });
    });

    test.each([
        ["an empty name", { en: "" }],
        ["a blank name", { en: "   " }],
        ["a name over 64 characters", { en: "x".repeat(65) }],
        ["a category over 64 characters", { en: "a", ec: "x".repeat(65) }],
        ["invalid data", { en: "a", ed: "not json" }],
    ])("rejects %s", (_label, params) => {
        expect(parseEvent(params)).toBeNull();
    });
});

describe("canonicalEventData", () => {
    test("sorts keys so identical payloads match", () => {
        expect(canonicalEventData('{"b":1,"a":"x"}')).toBe('{"a":"x","b":1}');
    });

    test("accepts strings, finite numbers and booleans", () => {
        expect(canonicalEventData('{"s":"x","n":1.5,"b":true}')).toBe(
            '{"b":true,"n":1.5,"s":"x"}',
        );
    });

    test("an empty object is no data", () => {
        expect(canonicalEventData("{}")).toBe("");
    });

    test.each([
        ["an array", "[1,2]"],
        ["a string", '"x"'],
        ["null", "null"],
        ["a nested object", '{"a":{"b":1}}'],
        ["an array value", '{"a":[1]}'],
        ["a null value", '{"a":null}'],
        [
            "more than 10 keys",
            JSON.stringify(
                Object.fromEntries(
                    Array.from({ length: 11 }, (_, i) => [`k${i}`, i]),
                ),
            ),
        ],
        [
            "more than 1 KB",
            JSON.stringify({ a: "x".repeat(MAX_EVENT_DATA_BYTES) }),
        ],
    ])("rejects %s", (_label, raw) => {
        expect(canonicalEventData(raw)).toBeNull();
    });
});

describe("writeEventDataPoint", () => {
    test("writes blobs in column order, indexed by site", () => {
        const dataset = { writeDataPoint: vi.fn() };

        writeEventDataPoint(dataset as unknown as AnalyticsEngineDataset, {
            siteId: "info",
            host: "info.example.com",
            path: "/ABC-123",
            country: "US",
            browserName: "Firefox",
            deviceType: "desktop",
            name: "download",
            category: "engagement",
            data: '{"file":"datasheet.pdf"}',
        });

        expect(dataset.writeDataPoint).toHaveBeenCalledWith({
            indexes: ["info"],
            blobs: [
                "info.example.com",
                "/ABC-123",
                "US",
                "Firefox",
                "desktop",
                "info",
                "download",
                "engagement",
                '{"file":"datasheet.pdf"}',
            ],
        });
    });

    test("is a no-op without a dataset", () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const dir = vi.spyOn(console, "dir").mockImplementation(() => {});

        expect(() =>
            writeEventDataPoint(undefined, {
                siteId: "info",
                name: "download",
                category: "",
                data: "",
            }),
        ).not.toThrow();

        log.mockRestore();
        dir.mockRestore();
    });
});
