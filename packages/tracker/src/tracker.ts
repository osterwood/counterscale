"use strict";

import * as Counterscale from "./index";

function findReporterScript() {
    const el = document.getElementById(
        "counterscale-script",
    ) as HTMLScriptElement;
    return el;
}

function getReporterUrl(script: HTMLScriptElement | null): string | undefined {
    if (!script?.src) {
        return undefined;
    }

    return new URL("collect", script.src).href;
}

function getLegacySiteId(): string | undefined {
    // backwards compatibility layer with legacy API for setting
    // site id using inline script + global variables
    type CommandName = "set" | "trackPageview";
    type CommandArgs = string[];
    type Command = [CommandName, ...CommandArgs];

    let siteId = undefined;
    const queue = (window.counterscale && window.counterscale.q) || [];
    queue.forEach(function (cmd: Command) {
        // only interested in grabbing siteId
        if (cmd[0] === "set" && cmd[1] === "siteId") {
            siteId = cmd[2];
        }
    });

    return siteId;
}

type QueuedCommand = [string, ...unknown[]];

function runCommand(cmd: QueuedCommand) {
    if (!Array.isArray(cmd) || cmd[0] !== "trackEvent") {
        return;
    }
    if (!Counterscale.isInitialized()) {
        return;
    }
    Counterscale.trackEvent(cmd[1] as Counterscale.TrackEventOpts);
}

/**
 * Exposes window.counterscale.trackEvent for sites that load the tracker with
 * a script tag. Calls made before the script loaded can be queued with
 * window.counterscale.q.push(["trackEvent", {...}]); they run here, and later
 * pushes run immediately. Does nothing (rather than throwing) if the tracker
 * didn't initialize.
 */
function exposeGlobalApi() {
    const existing = (window.counterscale || {}) as Window["counterscale"];
    const queued: QueuedCommand[] = Array.isArray(existing.q) ? existing.q : [];

    existing.trackEvent = (opts: Counterscale.TrackEventOpts) =>
        runCommand(["trackEvent", opts]);
    existing.q = { push: (cmd: QueuedCommand) => runCommand(cmd) };
    window.counterscale = existing;

    queued.forEach(runCommand);
}

function init() {
    const script = findReporterScript();
    const siteId = script?.getAttribute("data-site-id") || getLegacySiteId();
    const reportOnLocalhost =
        (script?.hasAttribute("data-report-localhost") &&
            script?.getAttribute("data-report-localhost") !== "false") ||
        false;

    const reporterUrl = getReporterUrl(script);

    if (siteId && reporterUrl) {
        Counterscale.init({
            siteId,
            reportOnLocalhost,
            reporterUrl,
            autoTrackPageviews: true,
        });
    }

    exposeGlobalApi();
}

(function () {
    // body (and thus, script elem) might not be accessible until
    // DOMContentLoaded, so wait for that first
    if (document.body === null) {
        document.addEventListener("DOMContentLoaded", () => {
            init();
        });
        return;
    }

    init();
})();
