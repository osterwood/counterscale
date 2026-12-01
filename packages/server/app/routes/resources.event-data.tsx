import type { LoaderFunctionArgs } from "react-router";

import { paramsFromUrl, getFiltersFromSearchParams } from "~/lib/utils";
import { requireAuth } from "~/lib/auth";
import type { EventFieldBreakdown } from "~/analytics/eventsQuery";

// Breakdown of one custom event's data, per field
export async function loader({ context, request }: LoaderFunctionArgs) {
    await requireAuth(request, context.cloudflare.env);
    const { eventsEngine } = context;

    const { interval, site } = paramsFromUrl(request.url);
    const url = new URL(request.url);
    const tz = url.searchParams.get("timezone") || "UTC";
    const event = url.searchParams.get("event") || "";
    const filters = getFiltersFromSearchParams(url.searchParams);

    if (!event) {
        return { event, fields: [] as EventFieldBreakdown[] };
    }

    return {
        event,
        fields: await eventsEngine.getEventDataBreakdown(
            site,
            event,
            interval,
            tz,
            filters,
        ),
    };
}
