import type { LoaderFunctionArgs } from "react-router";

import { paramsFromUrl, getFiltersFromSearchParams } from "~/lib/utils";
import { requireAuth } from "~/lib/auth";

// Breakdown of one custom event's data: ["key: value", count] rows
export async function loader({ context, request }: LoaderFunctionArgs) {
    await requireAuth(request, context.cloudflare.env);
    const { eventsEngine } = context;

    const { interval, site } = paramsFromUrl(request.url);
    const url = new URL(request.url);
    const tz = url.searchParams.get("timezone") || "UTC";
    const event = url.searchParams.get("event") || "";
    const filters = getFiltersFromSearchParams(url.searchParams);

    if (!event) {
        return { event, countsByProperty: [] as [string, number][] };
    }

    return {
        event,
        countsByProperty: await eventsEngine.getEventDataBreakdown(
            site,
            event,
            interval,
            tz,
            filters,
        ),
    };
}
