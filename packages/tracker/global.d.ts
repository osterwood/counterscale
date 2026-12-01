// Use a simpler approach with a comment to explain the type
declare global {
    interface Window {
        counterscale: {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            q?: any; // Command queue: an array before the tracker loads, then { push }
            init: (opts: any) => void;
            trackPageview: (opts?: any) => Promise<void>;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            trackEvent: (opts: any) => void;
            cleanup: () => void;
        };
    }
}

export {};
