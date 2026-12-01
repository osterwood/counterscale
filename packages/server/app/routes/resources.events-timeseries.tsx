import type { LoaderFunctionArgs } from "react-router";

import {
    getDateTimeRange,
    getFiltersFromSearchParams,
    getIntervalType,
    paramsFromUrl,
} from "~/lib/utils";
import { requireAuth } from "~/lib/auth";
import type { EventsTimeSeries } from "~/analytics/eventsQuery";

// Events over time for the events graph: one series per event name, or for
// one event, or per value of one of its fields (see getEventsTimeSeries)
export async function loader({ context, request }: LoaderFunctionArgs) {
    await requireAuth(request, context.cloudflare.env);
    const { eventsEngine } = context;

    const { interval, site } = paramsFromUrl(request.url);
    const url = new URL(request.url);
    const tz = url.searchParams.get("timezone") || "UTC";
    const event = url.searchParams.get("event") || undefined;
    const field = url.searchParams.get("field") || undefined;
    const filters = getFiltersFromSearchParams(url.searchParams);

    const intervalType = getIntervalType(interval);
    const { startDate, endDate } = getDateTimeRange(interval, tz);

    const { buckets, series }: EventsTimeSeries =
        await eventsEngine.getEventsTimeSeries(
            site,
            intervalType,
            startDate,
            endDate,
            tz,
            filters,
            event,
            field,
        );

    // recharts reads values by key, and labels (e.g. "a.pdf") aren't safe
    // keys, so series are keyed s0, s1, ... with their labels alongside
    const chartData = buckets.map((date, i) => {
        const point: Record<string, string | number> = { date };
        series.forEach((s, n) => {
            point[`s${n}`] = s.counts[i];
        });
        return point;
    });

    return {
        intervalType,
        chartData,
        labels: series.map((s) => s.label),
    };
}
