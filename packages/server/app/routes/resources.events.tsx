import { useEffect, useState } from "react";
import { useFetcher } from "react-router";

import type { LoaderFunctionArgs } from "react-router";

import PaginatedTableCard from "~/components/PaginatedTableCard";
import TableCard from "~/components/TableCard";
import { Card } from "~/components/ui/card";

import { paramsFromUrl, getFiltersFromSearchParams } from "~/lib/utils";
import { SearchFilters } from "~/lib/types";
import { requireAuth } from "~/lib/auth";
import { unsupportedEventFilters } from "~/analytics/eventsQuery";

import type { loader as eventDataLoader } from "./resources.event-data";

// Custom events by name: [eventName, count] rows
export async function loader({ context, request }: LoaderFunctionArgs) {
    await requireAuth(request, context.cloudflare.env);
    const { eventsEngine } = context;

    const { interval, site, page = 1 } = paramsFromUrl(request.url);
    const url = new URL(request.url);
    const tz = url.searchParams.get("timezone") || "UTC";
    const filters = getFiltersFromSearchParams(url.searchParams);

    return {
        countsByProperty: await eventsEngine.getCountByEventName(
            site,
            interval,
            tz,
            filters,
            Number(page),
        ),
        page: Number(page),
    };
}

const EventDataCard = ({
    siteId,
    interval,
    filters,
    timezone,
    event,
}: {
    siteId: string;
    interval: string;
    filters: SearchFilters;
    timezone: string;
    event: string;
}) => {
    const dataFetcher = useFetcher<typeof eventDataLoader>();

    useEffect(() => {
        dataFetcher.submit(
            { site: siteId, interval, timezone, ...filters, event },
            { method: "get", action: "/resources/event-data" },
        );
        // NOTE: dataFetcher is intentionally omitted from the useEffect dependency array
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siteId, interval, filters, timezone, event]);

    const countsByProperty: [string, number][] =
        dataFetcher.data?.countsByProperty || [];

    return (
        <Card
            id="event-data-card"
            className={dataFetcher.state === "loading" ? "opacity-60" : ""}
        >
            <TableCard
                countByProperty={countsByProperty.map(
                    ([label, count]) =>
                        [label, String(count)] as [string, string],
                )}
                columnHeaders={[`${event} data`, "Events"]}
            />
            {dataFetcher.state === "idle" && countsByProperty.length === 0 ? (
                <p className="px-4 pb-4 text-sm text-muted-foreground">
                    No data recorded with this event.
                </p>
            ) : null}
        </Card>
    );
};

/**
 * Custom events by name; clicking a name shows the breakdown of its data.
 * Filters that only exist on pageviews (referrer, UTM, browser version) don't
 * apply to events, and the card says so when one is active.
 */
export const EventsCards = ({
    siteId,
    interval,
    filters,
    timezone,
}: {
    siteId: string;
    interval: string;
    filters: SearchFilters;
    timezone: string;
}) => {
    const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
    const ignoredFilters = unsupportedEventFilters(filters || {});

    useEffect(() => {
        // a different site has different events
        setSelectedEvent(null);
    }, [siteId]);

    return (
        <div id="events-cards">
            <div className="grid md:grid-cols-2 gap-4">
                <PaginatedTableCard
                    siteId={siteId}
                    interval={interval}
                    columnHeaders={["Event", "Count"]}
                    dataFetcher={useFetcher<typeof loader>()}
                    loaderUrl="/resources/events"
                    filters={filters}
                    onClick={(event) => setSelectedEvent(event)}
                    timezone={timezone}
                />
                {selectedEvent ? (
                    <EventDataCard
                        siteId={siteId}
                        interval={interval}
                        filters={filters}
                        timezone={timezone}
                        event={selectedEvent}
                    />
                ) : (
                    <Card className="flex items-center justify-center p-4 text-sm text-muted-foreground">
                        Click an event to see its data.
                    </Card>
                )}
            </div>
            {ignoredFilters.length > 0 ? (
                <p
                    id="events-ignored-filters"
                    className="mt-2 text-xs text-muted-foreground"
                >
                    Events aren&apos;t filtered by {ignoredFilters.join(", ")}.
                </p>
            ) : null}
        </div>
    );
};
