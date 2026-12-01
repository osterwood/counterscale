import type { Client } from "./client";
import { sendEvent } from "./request";
import { getCanonicalUrl } from "./track";
import { getHostnameAndPath, isLocalhostAddress } from "../shared/utils";
import type { CollectRequestParams } from "../shared/types";

export type EventData = Record<string, string | number | boolean>;

export type TrackEventOpts = {
    name: string;
    category?: string;
    data?: EventData;
};

/**
 * Records a custom event (a download, a click, a form submission) on the
 * current page. Events are kept apart from pageviews and don't count as one.
 */
export function trackEvent(client: Client, opts: TrackEventOpts) {
    if (!opts || typeof opts.name !== "string" || opts.name.trim() === "") {
        return;
    }

    if (
        !client.reportOnLocalhost &&
        isLocalhostAddress(window.location.hostname)
    ) {
        return;
    }

    const location = getCanonicalUrl() ?? window.location;
    if (location.host === "" && navigator.userAgent.indexOf("Electron") < 0) {
        return;
    }

    const { hostname, path } = getHostnameAndPath(location.pathname, true);

    const params: CollectRequestParams = {
        sid: client.siteId,
        h: hostname,
        p: path,
        r: "",
        en: opts.name,
    };
    if (opts.category) {
        params.ec = opts.category;
    }
    if (opts.data && Object.keys(opts.data).length > 0) {
        params.ed = JSON.stringify(opts.data);
    }

    sendEvent(client.reporterUrl, params);
}
