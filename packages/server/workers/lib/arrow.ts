import { AnalyticsEngineAPI } from "../../app/analytics/query";
import { EventsEngineAPI } from "../../app/analytics/eventsQuery";
import { ColumnMappings } from "../../app/analytics/schema";
import {
    type Data,
    Float64,
    RecordBatch,
    Schema,
    Table,
    Utf8,
    makeData,
    tableToIPC,
} from "apache-arrow";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

dayjs.extend(utc);

type RecordValue = string | number | null | undefined;
type Record = { [key: string]: RecordValue };

function buildValidityBitmap(values: RecordValue[]): {
    nullCount: number;
    nullBitmap?: Uint8Array;
} {
    let nullCount = 0;
    for (const value of values) {
        if (value == null) {
            nullCount++;
        }
    }
    if (nullCount === 0) {
        return { nullCount };
    }

    const nullBitmap = new Uint8Array(Math.ceil(values.length / 64) * 8);
    for (let i = 0; i < values.length; i++) {
        if (values[i] != null) {
            nullBitmap[i >> 3] |= 1 << (i & 7);
        }
    }
    return { nullCount, nullBitmap };
}

// Build a Utf8 Data buffer directly from an array of strings.
// Bypasses apache-arrow's Builder path, which uses `new Function()` for
// validity-checking codegen and is forbidden by the Cloudflare Workers
// runtime ("Code generation from strings disallowed for this context").
function buildUtf8Data(values: (string | null | undefined)[]): Data<Utf8> {
    const encoder = new TextEncoder();
    const encoded: Uint8Array[] = new Array(values.length);
    let totalBytes = 0;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        const bytes = v == null ? new Uint8Array(0) : encoder.encode(String(v));
        encoded[i] = bytes;
        totalBytes += bytes.length;
    }
    const valueOffsets = new Int32Array(values.length + 1);
    const data = new Uint8Array(totalBytes);
    let pos = 0;
    for (let i = 0; i < values.length; i++) {
        valueOffsets[i] = pos;
        data.set(encoded[i], pos);
        pos += encoded[i].length;
    }
    valueOffsets[values.length] = pos;
    const { nullCount, nullBitmap } = buildValidityBitmap(values);
    return makeData({
        type: new Utf8(),
        length: values.length,
        nullCount,
        nullBitmap,
        valueOffsets,
        data,
    });
}

function buildFloat64Data(
    values: (number | null | undefined)[],
): Data<Float64> {
    const buf = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) {
        buf[i] = values[i] ?? 0;
    }
    const { nullCount, nullBitmap } = buildValidityBitmap(values);
    return makeData({
        type: new Float64(),
        length: values.length,
        nullCount,
        nullBitmap,
        data: buf,
    });
}

/**
 * Converts homogeneous records to an Arrow Table without Builder codegen and
 * preserves null or undefined values as Arrow nulls. Column type is inferred
 * from the first non-null sample: `number` becomes Float64, otherwise Utf8.
 */
export function recordsToTable(records: Record[]): Table {
    if (records.length === 0) {
        return new Table(new Schema([]));
    }
    const columnNames = Object.keys(records[0]);
    const children: { [name: string]: Data } = {};
    for (const name of columnNames) {
        let sample: RecordValue = undefined;
        for (const r of records) {
            const v = r[name];
            if (v != null) {
                sample = v;
                break;
            }
        }
        const values = records.map((r) => r[name]);
        if (typeof sample === "number") {
            children[name] = buildFloat64Data(values as (number | null)[]);
        } else {
            children[name] = buildUtf8Data(
                values.map((v) => (v == null ? null : String(v))),
            );
        }
    }
    return new Table(new RecordBatch(children));
}

type ArchiveCredentials = {
    accountId: string;
    bearerToken: string;
    dataset?: string;
};

/** The UTC day before `now`: its date and [start, end) range. */
export function previousUtcDay(now: Date = new Date()) {
    const start = dayjs(now).utc().startOf("day").subtract(1, "day");
    return {
        date: start.format("YYYY-MM-DD"),
        start: start.toDate(),
        end: start.add(1, "day").toDate(),
    };
}

/** Writes records to the bucket as an Arrow IPC file. */
async function putArrow(bucket: R2Bucket, filename: string, records: Record[]) {
    // Build Arrow table without invoking codegen-based builders.
    const table = recordsToTable(records);
    await bucket.put(filename, new Uint8Array(tableToIPC(table, "file")));
    console.log(`Saved ${records.length} records to ${filename}`);
    return { filename, recordCount: records.length };
}

/**
 * Archives yesterday's (UTC) pageviews to `analytics-YYYY-MM-DD.arrow`: one
 * row per UTC hour, site and combination of columns, with views, visitors and
 * bounces.
 */
export async function extractAsArrow(
    { accountId, bearerToken, dataset }: ArchiveCredentials,
    bucket: R2Bucket,
    now: Date = new Date(),
) {
    const api = new AnalyticsEngineAPI(accountId, bearerToken, dataset);
    const day = previousUtcDay(now);

    // Get all columns we want to extract
    const columns = Object.keys(ColumnMappings).filter(
        (key) => key !== "siteId" && key !== "newVisitor" && key !== "bounce",
    ) as (keyof typeof ColumnMappings)[];

    const data = await api.getAllCountsByAllColumnsForAllSites(
        columns,
        day.start,
        day.end,
    );

    const records: Record[] = [];
    data.forEach((counts, key) => {
        const [date, hour, siteId, ...columnValues] = key;
        const record: Record = {
            date,
            hour: Number(hour),
            siteId,
            views: counts.views,
            visitors: counts.visitors,
            bounces: counts.bounces,
        };
        columns.forEach((column, index) => {
            record[column] = columnValues[index];
        });
        records.push(record);
    });

    return putArrow(bucket, `analytics-${day.date}.arrow`, records);
}

/**
 * Archives yesterday's (UTC) custom events to `events-YYYY-MM-DD.arrow`: one
 * row per UTC hour, site and combination of event columns, with a count. Events have no
 * visitor or bounce counts.
 */
export async function extractEventsAsArrow(
    { accountId, bearerToken, dataset }: ArchiveCredentials,
    bucket: R2Bucket,
    now: Date = new Date(),
) {
    const api = new EventsEngineAPI(accountId, bearerToken, dataset);
    const day = previousUtcDay(now);
    const rows = await api.getAllEventCountsForAllSites(day.start, day.end);
    return putArrow(bucket, `events-${day.date}.arrow`, rows);
}

// IIFE for testing
if (import.meta.url === `file://${process.argv[1]}`) {
    (async () => {
        // Mock R2 bucket for local testing
        const mockBucket = {
            put: async (filename: string, data: Uint8Array) => {
                console.log(
                    `Mock: Would save ${data.length} bytes to ${filename}`,
                );
                return {
                    key: filename,
                    version: "mock",
                    size: data.length,
                    etag: "mock",
                    httpEtag: "mock",
                    uploaded: new Date(),
                    checksums: { md5: "mock", sha1: "mock", sha256: "mock" },
                    storageClass: "STANDARD",
                    writeHttpMetadata: {},
                };
            },
            head: async () => null,
            get: async () => null,
            delete: async () => {},
            createMultipartUpload: async () => ({
                uploadId: "mock",
                key: "mock",
                uploadPart: async () => ({ partNumber: 1, etag: "mock" }),
                abort: async () => {},
                complete: async () => ({
                    key: "mock",
                    version: "mock",
                    size: 0,
                    etag: "mock",
                    httpEtag: "mock",
                    uploaded: new Date(),
                    checksums: { md5: "mock", sha1: "mock", sha256: "mock" },
                    storageClass: "STANDARD",
                    writeHttpMetadata: {},
                }),
            }),
            resumeMultipartUpload: async () => ({
                uploadId: "mock",
                key: "mock",
                uploadPart: async () => ({ partNumber: 1, etag: "mock" }),
                abort: async () => {},
                complete: async () => ({
                    key: "mock",
                    version: "mock",
                    size: 0,
                    etag: "mock",
                    httpEtag: "mock",
                    uploaded: new Date(),
                    checksums: { md5: "mock", sha1: "mock", sha256: "mock" },
                    storageClass: "STANDARD",
                    writeHttpMetadata: {},
                }),
            }),
            list: async () => ({
                objects: [],
                delimitedPrefixes: [],
                truncated: false,
            }),
        } as unknown as R2Bucket;

        // Get credentials from environment variables
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
        const bearerToken = process.env.CLOUDFLARE_API_TOKEN;

        if (!accountId || !bearerToken) {
            console.error(
                "Error: Please set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN environment variables",
            );
            process.exit(1);
        }

        try {
            const result = await extractAsArrow(
                {
                    accountId,
                    bearerToken,
                    dataset: process.env.CF_DATASET_NAME,
                },
                mockBucket,
            );
            console.log("Success:", result);
            const eventsResult = await extractEventsAsArrow(
                {
                    accountId,
                    bearerToken,
                    dataset: process.env.CF_EVENTS_DATASET_NAME,
                },
                mockBucket,
            );
            console.log("Success:", eventsResult);
        } catch (error) {
            console.error("Error:", error);
            process.exit(1);
        }
    })();
}
