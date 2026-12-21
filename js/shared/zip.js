/**
 * ============================================================================
 * zip.js loader
 * ============================================================================
 * Loads the ZIP library on demand, so neither viewer's boot depends on it.
 * The library ships with the site (js/vendor/zip.min.js, zip.js 2.25.0), so
 * opening a .zip export never needs an internet connection. The URL
 * carries the release token, and the service worker caches it for offline use.
 * ============================================================================
 */
export const ZIP_JS_PATH = "js/vendor/zip.min.js";
export const ZIP_JS_URL = new URL("../vendor/zip.min.js?v=1.10.3", import.meta.url).href;

let zipPromise = null;

export function loadZip() {
    if (!zipPromise) {
        zipPromise = import(ZIP_JS_URL)
            .then((api) => {
                api.configure({ useDecompressionStream: typeof DecompressionStream !== "undefined" });
                return api;
            })
            .catch((error) => {
                zipPromise = null; // allow a retry
                console.error(error);
                throw new Error("The ZIP reader couldn't be loaded. Reload the page and try again.");
            });
    }
    return zipPromise;
}
