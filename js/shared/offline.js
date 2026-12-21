/**
 * ============================================================================
 * Offline warm-up
 * ============================================================================
 * The site needs a connection only to be opened. Everything after that runs
 * in the page, so the libraries a viewer fetches on demand (the ZIP reader,
 * the Wrapped image generator) are loaded in the background once the viewer
 * is idle: opening a .zip or downloading Wrapped later works even if the
 * connection has dropped in the meantime. Failures are ignored here; the real
 * call retries and reports them.
 * ============================================================================
 */
import { loadZip } from "./zip.js?v=1.10.3";
import { loadHtml2Canvas } from "./html2canvas.js?v=1.10.3";

export function warmOfflineLibraries() {
    const run = () => {
        loadZip().catch(() => {});
        loadHtml2Canvas().catch(() => {});
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1500);
}
