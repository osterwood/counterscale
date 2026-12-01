import { useEffect, useState } from "react";
import { useFetcher } from "react-router";

import type { LoaderFunctionArgs } from "react-router";

import EventsChart from "~/components/EventsChart";
import PaginationButtons from "~/components/PaginationButtons";
import TableCard from "~/components/TableCard";
import { Card, CardContent } from "~/components/ui/card";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";

import { paramsFromUrl, getFiltersFromSearchParams } from "~/lib/utils";
import { SearchFilters } from "~/lib/types";
import { requireAuth } from "~/lib/auth";
import { unsupportedEventFilters } from "~/analytics/eventsQuery";
import type { EventFieldBreakdown } from "~/analytics/eventsQuery";

import type { loader as eventDataLoader } from "./resources.event-data";
import type { loader as eventsTimeSeriesLoader } from "./resources.events-timeseries";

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

type EventsProps = {
    siteId: string;
    interval: string;
    filters: SearchFilters;
    timezone: string;
};

function eventsTitle(event: string | null, field: string | null) {
    if (!event) return "Events";
    return field ? `Event · ${event} · ${field}` : `Event · ${event}`;
}

/**
 * Events over time: a line per event name; for a selected event, its line;
 * for a selected field of it, a line per value of that field.
 */
const EventsGraphCard = ({
    siteId,
    interval,
    filters,
    timezone,
    event,
    field,
}: EventsProps & { event: string | null; field: string | null }) => {
    const dataFetcher = useFetcher<typeof eventsTimeSeriesLoader>();

    useEffect(() => {
        const params: Record<string, string> = {
            site: siteId,
            interval,
            timezone,
            ...(filters as Record<string, string>),
        };
        if (event) params.event = event;
        if (event && field) params.field = field;

        dataFetcher.submit(params, {
            method: "get",
            action: "/resources/events-timeseries",
        });
        // NOTE: dataFetcher is intentionally omitted from the useEffect dependency array
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siteId, interval, filters, timezone, event, field]);

    const { chartData, labels, intervalType } = dataFetcher.data || {};
    const empty = dataFetcher.state === "idle" && labels?.length === 0;

    return (
        <Card
            id="events-graph"
            className={dataFetcher.state === "loading" ? "opacity-60" : ""}
        >
            <CardContent>
                <div className="pt-4 font-medium text-sm">
                    {eventsTitle(event, field)}
                </div>
                <div className="h-72 pt-2 -m-4 -mr-10 -ml-10 sm:-m-2 sm:-ml-6 sm:-mr-6">
                    {empty ? (
                        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                            No events recorded in this period.
                        </div>
                    ) : chartData && labels ? (
                        <EventsChart
                            // new series: start without a hover or highlight
                            key={`${event}|${field}`}
                            data={chartData}
                            labels={labels}
                            intervalType={intervalType}
                            mode={event && field ? "bars" : "lines"}
                        />
                    ) : null}
                </div>
            </CardContent>
        </Card>
    );
};

/**
 * Events by name. The selected event expands to list its data fields;
 * clicking a field graphs a line per value of it.
 */
const EventsListCard = ({
    siteId,
    interval,
    filters,
    timezone,
    selectedEvent,
    selectedField,
    fields,
    onSelectEvent,
    onSelectField,
}: EventsProps & {
    selectedEvent: string | null;
    selectedField: string | null;
    fields: EventFieldBreakdown[];
    onSelectEvent: (event: string) => void;
    onSelectField: (field: string) => void;
}) => {
    const dataFetcher = useFetcher<typeof loader>();
    const [page, setPage] = useState(1);

    useEffect(() => {
        dataFetcher.submit(
            { site: siteId, interval, timezone, ...filters, page },
            { method: "get", action: "/resources/events" },
        );
        // NOTE: dataFetcher is intentionally omitted from the useEffect dependency array
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siteId, interval, filters, timezone, page]);

    const rows: [string, number][] = dataFetcher.data?.countsByProperty || [];
    const total = rows.reduce((sum, [, count]) => sum + count, 0);
    const countFormatter = Intl.NumberFormat("en", { notation: "compact" });
    const gridCols = "grid-cols-[minmax(0,1fr),minmax(0,8ch)]";

    return (
        <Card
            id="events-list"
            className={dataFetcher.state === "loading" ? "opacity-60" : ""}
        >
            <div className="grid grid-rows-[auto,40px] h-full">
                <Table>
                    <TableHeader>
                        <TableRow
                            className={`${gridCols} hover:bg-transparent`}
                        >
                            <TableHead className="text-left">Event</TableHead>
                            <TableHead className="text-right pr-4 pl-0">
                                Count
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map(([event, count]) => {
                            const selected = event === selectedEvent;
                            return (
                                <div key={event}>
                                    <TableRow
                                        id={`event-row-${event}`}
                                        className={`${gridCols} ${selected ? "font-semibold" : ""}`}
                                        width={
                                            total > 0
                                                ? `${((count / total) * 100).toFixed(2)}%`
                                                : undefined
                                        }
                                    >
                                        <TableCell className="font-medium min-w-48">
                                            <button
                                                onClick={() =>
                                                    onSelectEvent(event)
                                                }
                                                aria-expanded={selected}
                                                className="hover:underline text-left truncate"
                                            >
                                                {selected ? "▾ " : "▸ "}
                                                {event}
                                            </button>
                                        </TableCell>
                                        <TableCell className="text-right min-w-16">
                                            {countFormatter.format(count)}
                                        </TableCell>
                                    </TableRow>
                                    {selected
                                        ? fields.map(({ field }) => (
                                              <TableRow
                                                  key={field}
                                                  id={`event-field-row-${field}`}
                                                  className={`${gridCols} ${field === selectedField ? "bg-muted" : ""}`}
                                              >
                                                  <TableCell className="pl-10 min-w-48">
                                                      <button
                                                          onClick={() =>
                                                              onSelectField(
                                                                  field,
                                                              )
                                                          }
                                                          className={`hover:underline text-left truncate ${field === selectedField ? "font-semibold" : ""}`}
                                                      >
                                                          {field}
                                                      </button>
                                                  </TableCell>
                                                  <TableCell />
                                              </TableRow>
                                          ))
                                        : null}
                                </div>
                            );
                        })}
                    </TableBody>
                </Table>
                <PaginationButtons
                    page={page}
                    hasMore={rows.length === 10}
                    handlePagination={setPage}
                />
            </div>
        </Card>
    );
};

/** One table per data field of the selected event. */
const EventDataPanes = ({
    event,
    fields,
    loading,
}: {
    event: string;
    fields: EventFieldBreakdown[];
    loading: boolean;
}) => {
    if (fields.length === 0) {
        return (
            <Card
                id="event-data-card"
                className={`flex items-center justify-center p-4 text-sm text-muted-foreground ${loading ? "opacity-60" : ""}`}
            >
                {loading ? "Loading…" : `No data recorded with ${event}.`}
            </Card>
        );
    }

    // one table per data field, so each table's bars are relative to that field
    return (
        <div
            id="event-data-card"
            className={`flex flex-col gap-4 ${loading ? "opacity-60" : ""}`}
        >
            {fields.map(({ field, values }) => (
                <Card key={field} id={`event-data-${field}`}>
                    <TableCard
                        countByProperty={values.map(
                            ([value, count]) =>
                                [value, String(count)] as [string, string],
                        )}
                        columnHeaders={[`Event · ${event} · ${field}`, "Count"]}
                    />
                </Card>
            ))}
        </div>
    );
};

/**
 * The Events section: a graph of events over time, the list of events, and
 * the selected event's data. Selecting an event graphs just that event and
 * lists its fields; selecting a field graphs a line per value of it.
 * Filters that only exist on pageviews (referrer, UTM, browser version) don't
 * apply to events, and the section says so when one is active.
 */
export const EventsCards = ({
    siteId,
    interval,
    filters,
    timezone,
}: EventsProps) => {
    const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
    const [selectedField, setSelectedField] = useState<string | null>(null);
    const ignoredFilters = unsupportedEventFilters(filters || {});
    const dataFetcher = useFetcher<typeof eventDataLoader>();

    useEffect(() => {
        // a different site has different events
        setSelectedEvent(null);
        setSelectedField(null);
    }, [siteId]);

    useEffect(() => {
        if (!selectedEvent) return;
        dataFetcher.submit(
            {
                site: siteId,
                interval,
                timezone,
                ...filters,
                event: selectedEvent,
            },
            { method: "get", action: "/resources/event-data" },
        );
        // NOTE: dataFetcher is intentionally omitted from the useEffect dependency array
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siteId, interval, filters, timezone, selectedEvent]);

    // data for an event that's no longer selected is ignored
    const fields: EventFieldBreakdown[] =
        selectedEvent && dataFetcher.data?.event === selectedEvent
            ? dataFetcher.data.fields
            : [];

    function selectEvent(event: string) {
        // clicking the selected event again goes back to all events
        setSelectedEvent(event === selectedEvent ? null : event);
        setSelectedField(null);
    }

    function selectField(field: string) {
        setSelectedField(field === selectedField ? null : field);
    }

    const props = { siteId, interval, filters, timezone };

    return (
        <div id="events-cards">
            <div className="mb-4">
                <EventsGraphCard
                    {...props}
                    event={selectedEvent}
                    field={selectedField}
                />
            </div>
            <div className="grid md:grid-cols-2 gap-4">
                <EventsListCard
                    {...props}
                    selectedEvent={selectedEvent}
                    selectedField={selectedField}
                    fields={fields}
                    onSelectEvent={selectEvent}
                    onSelectField={selectField}
                />
                {selectedEvent ? (
                    <EventDataPanes
                        event={selectedEvent}
                        fields={fields}
                        loading={dataFetcher.state === "loading"}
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
