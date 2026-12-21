/**
 * ============================================================================
 * html2canvas loader
 * ============================================================================
 * The Wrapped PNG is drawn with html2canvas. The library ships with the site
 * (js/vendor/html2canvas.min.js) and is added as a classic script the first
 * time it is needed, or earlier by the offline warm-up (see offline.js).
 * ============================================================================
 */
export const HTML2CANVAS_PATH = "js/vendor/html2canvas.min.js";
export const HTML2CANVAS_URL = new URL("../vendor/html2canvas.min.js?v=1.10.3", import.meta.url).href;

let html2canvasPromise = null;

export function loadHtml2Canvas() {
    if (typeof globalThis.html2canvas !== "undefined") return Promise.resolve();
    if (!html2canvasPromise) {
        html2canvasPromise = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = HTML2CANVAS_URL;
            script.onload = resolve;
            script.onerror = () => {
                html2canvasPromise = null; // allow a retry
                script.remove();
                reject(new Error("Failed to load image generator"));
            };
            document.head.appendChild(script);
        });
    }
    return html2canvasPromise;
}
