import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    init: vi.fn(),
    isInitialized: vi.fn(() => true),
    trackEvent: vi.fn(),
}));

vi.mock("../index", () => ({
    init: mocks.init,
    isInitialized: mocks.isInitialized,
    trackEvent: mocks.trackEvent,
}));

describe("tracker loader", () => {
    afterEach(() => {
        document.body.innerHTML = "";
        mocks.init.mockReset();
        mocks.trackEvent.mockReset();
        mocks.isInitialized.mockReset();
        mocks.isInitialized.mockReturnValue(true);
        // @ts-expect-error - reset the global between tests
        delete window.counterscale;
        vi.resetModules();
    });

    test.each([
        {
            name: "default filename",
            scriptUrl: "https://example.com/tracker.js",
            reporterUrl: "https://example.com/collect",
        },
        {
            name: "custom filename",
            scriptUrl: "https://example.com/analytics.js",
            reporterUrl: "https://example.com/collect",
        },
        {
            name: "deployment subpath",
            scriptUrl: "https://example.com/apps/counterscale/custom.js",
            reporterUrl: "https://example.com/apps/counterscale/collect",
        },
        {
            name: "query and hash components",
            scriptUrl:
                "https://example.com/apps/counterscale/custom.js?v=123#loader",
            reporterUrl: "https://example.com/apps/counterscale/collect",
        },
    ])(
        "derives the collect endpoint for $name",
        async ({ scriptUrl, reporterUrl }) => {
            document.body.innerHTML = `<script id="counterscale-script" data-site-id="test-site" src="${scriptUrl}"></script>`;

            await import("../tracker");

            expect(mocks.init).toHaveBeenCalledOnce();
            expect(mocks.init).toHaveBeenCalledWith({
                siteId: "test-site",
                reportOnLocalhost: false,
                reporterUrl,
                autoTrackPageviews: true,
            });
        },
    );

    describe("window.counterscale.trackEvent", () => {
        const script = `<script id="counterscale-script" data-site-id="test-site" src="https://example.com/tracker.js"></script>`;

        test("is exposed and records events", async () => {
            document.body.innerHTML = script;
            await import("../tracker");

            window.counterscale.trackEvent({ name: "download" });

            expect(mocks.trackEvent).toHaveBeenCalledWith({ name: "download" });
        });

        test("runs events queued before the script loaded", async () => {
            // @ts-expect-error - a page's snippet sets up only the queue
            window.counterscale = {
                q: [
                    ["set", "siteId", "legacy-site"],
                    ["trackEvent", { name: "early" }],
                ],
            };
            document.body.innerHTML = script;
            await import("../tracker");

            expect(mocks.trackEvent).toHaveBeenCalledWith({ name: "early" });

            window.counterscale.q.push(["trackEvent", { name: "late" }]);
            expect(mocks.trackEvent).toHaveBeenCalledWith({ name: "late" });
        });

        test("does nothing when the tracker didn't initialize", async () => {
            mocks.isInitialized.mockReturnValue(false);
            document.body.innerHTML = `<script id="counterscale-script" src="https://example.com/tracker.js"></script>`;
            await import("../tracker");

            expect(mocks.init).not.toHaveBeenCalled();
            expect(() =>
                window.counterscale.trackEvent({ name: "download" }),
            ).not.toThrow();
            expect(mocks.trackEvent).not.toHaveBeenCalled();
        });
    });
});
