import {
    Bar,
    CartesianGrid,
    ComposedChart,
    LabelList,
    Legend,
    Line,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";

import { useState } from "react";

import { Card } from "./ui/card";

// One color per line (at most 8; see MAX_SERIES). The first is the dashboard's
// chart orange, so a single line matches the visitors graph.
export const SERIES_COLORS = [
    "#F46A3D",
    "#2F6FDE",
    "#2E9E6A",
    "#8B5CF6",
    "#D4A017",
    "#E0528A",
    "#14A3B8",
    "#56726C",
];

function dateStringToLocalDateObj(dateString: string): Date {
    const date = new Date(dateString);
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date;
}

function formatDate(date: string, intervalType?: string): string {
    const dateObj = dateStringToLocalDateObj(date);
    return intervalType === "HOUR"
        ? dateObj.toLocaleTimeString("en-us", {
              hour: "numeric",
              minute: "numeric",
          })
        : dateObj.toLocaleDateString("en-us", {
              weekday: "short",
              month: "short",
              day: "numeric",
          });
}

function EventsTooltip(
    props: {
        active?: boolean;
        label?: string;
        payload?: { dataKey: string; value: number; color: string }[];
    } & { labels: string[] },
) {
    const { active, payload, label, labels } = props;
    if (!active || !payload || payload.length === 0 || !label) {
        return null;
    }

    const formattedDate = dateStringToLocalDateObj(label).toLocaleString(
        "en-us",
        {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            timeZoneName: "short",
        },
    );

    return (
        <Card className="p-2 shadow-lg leading-normal">
            <div className="font-semibold">{formattedDate}</div>
            {[...payload]
                .sort((a, b) => b.value - a.value)
                .map((item) => (
                    <div key={item.dataKey}>
                        <span style={{ color: item.color }}>•</span>{" "}
                        {`${item.value} ${labels[Number(item.dataKey.slice(1))]}`}
                    </div>
                ))}
        </Card>
    );
}

type LegendItem = { key: string; label: string; color: string };

/**
 * The legend, most frequent first. With values (the stacked bars), each item
 * shows its count for the day under the cursor, or the period total when the
 * cursor isn't over the chart.
 */
function SeriesLegend({
    items,
    values,
    heading,
    square,
    onHover,
}: {
    items: LegendItem[];
    values?: number[];
    heading?: string;
    square: boolean;
    onHover: (key: string | null) => void;
}) {
    const countFormatter = Intl.NumberFormat("en");
    return (
        <div id="events-legend" className="text-xs">
            {heading !== undefined ? (
                <div className="mb-1 font-medium text-muted-foreground">
                    {heading}
                </div>
            ) : null}
            <ul onMouseLeave={() => onHover(null)}>
                {items.map(({ key, label, color }, n) => (
                    <li
                        key={key}
                        className="flex items-center gap-1.5 py-0.5 cursor-default"
                        onMouseEnter={() => onHover(key)}
                        onMouseLeave={() => onHover(null)}
                    >
                        <span
                            className="shrink-0"
                            style={{
                                backgroundColor: color,
                                width: 10,
                                height: square ? 10 : 2,
                            }}
                        />
                        <span title={label} className="min-w-0 flex-1 truncate">
                            {label}
                        </span>
                        {values ? (
                            <span className="shrink-0 tabular-nums">
                                {countFormatter.format(values[n] ?? 0)}
                            </span>
                        ) : null}
                    </li>
                ))}
            </ul>
        </div>
    );
}

/**
 * Events over time. "lines" draws a line per series, with a tooltip; "bars"
 * stacks the series into one bar per bucket, which stays readable with many
 * series, and shows the counts in the legend instead of a tooltip.
 */
export default function EventsChart({
    data,
    labels,
    intervalType,
    mode = "lines",
}: {
    data: Record<string, string | number>[];
    labels: string[];
    intervalType?: string;
    mode?: "lines" | "bars";
}) {
    // series key (s0, s1, ...) under the cursor in the legend
    const [hovered, setHovered] = useState<string | null>(null);
    // index into data of the bucket under the cursor in the chart
    const [activeIndex, setActiveIndex] = useState<number | null>(null);

    if (data.length === 0 || labels.length === 0) {
        return null;
    }

    const bars = mode === "bars";
    const color = (n: number) => SERIES_COLORS[n % SERIES_COLORS.length];
    const opacity = (key: string) => (hovered && hovered !== key ? 0.2 : 1);

    // Series are most frequent first. The legend lists them in that order,
    // top to bottom; they're drawn in reverse, so a stack has the most frequent
    // on top (matching the legend) and the most frequent line is drawn last.
    const items: LegendItem[] = labels.map((label, n) => ({
        key: `s${n}`,
        label,
        color: color(n),
    }));

    const active =
        activeIndex !== null && activeIndex < data.length
            ? data[activeIndex]
            : null;
    const values = items.map(({ key }) =>
        active
            ? Number(active[key]) || 0
            : data.reduce((sum, point) => sum + (Number(point[key]) || 0), 0),
    );
    const heading = active
        ? formatDate(active.date as string, intervalType)
        : "Total";

    // With bars and a series hovered in the legend, label each stack with
    // that series' count: an invisible line along the stack tops carries it.
    const labelKey = bars && hovered ? hovered : null;
    const chartData = labelKey
        ? data.map((point) => ({
              ...point,
              __top: items.reduce(
                  (sum, { key }) => sum + (Number(point[key]) || 0),
                  0,
              ),
              __label: Number(point[labelKey]) || 0,
          }))
        : data;

    // omit first and last
    const xAxisTicks = data.slice(1, -1).map((point) => point.date as string);

    return (
        <ResponsiveContainer width="100%" height="100%" minWidth={100}>
            <ComposedChart
                data={chartData}
                margin={{ top: 10, right: 30, left: 0, bottom: 0 }}
                onMouseMove={(state) => {
                    // the cursor is over the plot, not the legend, so a
                    // legend item's mouseleave can't have been missed
                    if (state?.isTooltipActive) setHovered(null);
                    const index = state?.activeTooltipIndex;
                    setActiveIndex(typeof index === "number" ? index : null);
                }}
                onMouseLeave={() => setActiveIndex(null)}
            >
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                    dataKey="date"
                    tickMargin={8}
                    ticks={xAxisTicks}
                    tickFormatter={(date) => formatDate(date, intervalType)}
                    tick={{ fill: "grey", fontSize: 14 }}
                />
                <YAxis
                    allowDecimals={false}
                    tickLine={false}
                    tickMargin={5}
                    tick={{ fill: "grey", fontSize: 14 }}
                />
                {/* with bars, the tooltip only shades the hovered bucket; its
                    counts are in the legend */}
                <Tooltip
                    content={
                        bars ? () => null : <EventsTooltip labels={labels} />
                    }
                />
                <Legend
                    layout="vertical"
                    align="right"
                    verticalAlign="middle"
                    wrapperStyle={{ paddingLeft: 16, width: 200 }}
                    content={() => (
                        <SeriesLegend
                            items={items}
                            values={bars ? values : undefined}
                            heading={bars ? heading : undefined}
                            square={bars}
                            onHover={setHovered}
                        />
                    )}
                />
                {items
                    .map((item, n) => ({ ...item, n }))
                    .reverse()
                    .map(({ key, label, color }) =>
                        bars ? (
                            <Bar
                                key={label}
                                dataKey={key}
                                stackId="values"
                                fill={color}
                                fillOpacity={opacity(key)}
                                isAnimationActive={false}
                            />
                        ) : (
                            <Line
                                key={label}
                                dataKey={key}
                                stroke={color}
                                strokeOpacity={opacity(key)}
                                strokeWidth={2}
                                dot={false}
                                isAnimationActive={false}
                            />
                        ),
                    )}
                {labelKey ? (
                    <Line
                        dataKey="__top"
                        stroke="none"
                        dot={false}
                        activeDot={false}
                        legendType="none"
                        isAnimationActive={false}
                    >
                        <LabelList
                            dataKey="__label"
                            position="top"
                            offset={6}
                            className="fill-foreground text-xs"
                        />
                    </Line>
                ) : null}
            </ComposedChart>
        </ResponsiveContainer>
    );
}
