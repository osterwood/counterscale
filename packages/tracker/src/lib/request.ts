import type { CollectRequestParams, CacheResponse } from "../shared/types";
import { buildCollectUrl } from "../shared/request";

const REQUEST_TIMEOUT = 1000;

/**
 * Checks the cache status by calling the /cache endpoint
 * @param baseUrl The base URL for the API
 * @param siteId The site ID to include in the cache URL
 * @returns A promise that resolves to the cache status
 */
export function checkCacheStatus(
    baseUrl: string,
    siteId: string,
): Promise<CacheResponse> {
    return new Promise((resolve) => {
        // Default fallback response for any error case
        const fallbackResponse: CacheResponse = {
            ht: 1, // Assume first hit (new visit)
        };

        // Replace the final /collect path segment with /cache and add site ID as a query parameter
        // This ensures we don't accidentally replace "collect" if it appears in the hostname or elsewhere
        const cacheUrl = `${baseUrl.replace(/\/collect$/, "/cache")}?sid=${encodeURIComponent(siteId)}`;
        const xhr = new XMLHttpRequest();

        xhr.open("GET", cacheUrl, true);
        xhr.timeout = REQUEST_TIMEOUT;
        // needs to be text/plain or triggers preflight
        xhr.setRequestHeader("Content-Type", "text/plain");

        xhr.onload = function () {
            if (xhr.status === 200) {
                try {
                    const response = JSON.parse(
                        xhr.responseText,
                    ) as CacheResponse;
                    resolve(response);
                } catch {
                    // If parsing fails, use fallback
                    resolve(fallbackResponse);
                }
            } else {
                // If request fails, use fallback
                resolve(fallbackResponse);
            }
        };

        // Use fallback for error cases
        xhr.onerror = () => resolve(fallbackResponse);
        xhr.ontimeout = () => resolve(fallbackResponse);

        xhr.send();
    });
}

/**
 * Makes a request to the collect endpoint
 * @param url The collect endpoint URL
 * @param params The parameters to send
 */
export function makeRequest(url: string, params: CollectRequestParams) {
    const xhr = new XMLHttpRequest();
    const fullUrl = buildCollectUrl(url, params); // Don't filter empty strings for browser compatibility

    xhr.open("GET", fullUrl, true);
    xhr.setRequestHeader("Content-Type", "text/plain");
    xhr.timeout = REQUEST_TIMEOUT;
    xhr.send();
}

/**
 * Sends an event to the collect endpoint. Uses fetch with keepalive, so the
 * request still completes when the event comes from a click that leaves the
 * page (a download or an outbound link). Falls back to XHR without fetch.
 * @param url The collect endpoint URL
 * @param params The parameters to send
 */
export function sendEvent(url: string, params: CollectRequestParams) {
    const fullUrl = buildCollectUrl(url, params);

    if (typeof fetch === "function") {
        fetch(fullUrl, {
            method: "GET",
            mode: "no-cors",
            credentials: "omit",
            keepalive: true,
        }).catch(() => {
            // events are best-effort
        });
        return;
    }

    makeRequest(url, params);
}
