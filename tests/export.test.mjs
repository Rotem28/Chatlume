import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { versioned } from "./versioned.mjs";

const { exportChatAsHTML } = await versioned("../js/export.js");

async function captureExport(options) {
    const previousDocument = globalThis.document;
    const createObjectURL = URL.createObjectURL;
    const revokeObjectURL = URL.revokeObjectURL;
    const originalSetTimeout = globalThis.setTimeout;
    let capturedBlob;
    globalThis.document = {
        createElement: () => ({ style: {}, click() {} }),
        body: { appendChild() {}, removeChild() {} }
    };
    URL.createObjectURL = (blob) => {
        capturedBlob = blob;
        return "blob:chatlume-test";
    };
    URL.revokeObjectURL = () => {};
    globalThis.setTimeout = (callback) => {
        callback();
        return 0;
    };

    try {
        exportChatAsHTML(options);
        return await capturedBlob.text();
    } finally {
        globalThis.document = previousDocument;
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = revokeObjectURL;
        globalThis.setTimeout = originalSetTimeout;
    }
}

describe("HTML export", () => {
    test("preserves all messages and metadata when no sender filter is active", async () => {
        const html = await captureExport({
            title: "Family Chat",
            messageCount: 2,
            messages: [
                { type: "date", label: "Jan 1, 2024" },
                { type: "system", text: "Alice added Bob" },
                { type: "msg", sender: "Alice", text: "Hello" },
                { type: "msg", sender: "Bob", text: "Hi" }
            ]
        });

        assert.match(html, /ChatLume Export — Family Chat/);
        assert.match(html, /2 messages/);
        assert.match(html, /Alice added Bob/);
        assert.match(html, /Hello/);
        assert.match(html, /Hi/);
    });

    test("exports only the selected participants with accurate title and count", async () => {
        const html = await captureExport({
            title: "Project (2 participants)",
            messageCount: 2,
            messages: [
                { type: "date", label: "Jan 1, 2024" },
                { type: "msg", sender: "Alice", text: "Ready" },
                { type: "msg", sender: "Ravi", text: "Go" }
            ]
        });

        assert.match(html, /ChatLume Export — Project \(2 participants\)/);
        assert.match(html, /2 messages/);
        assert.match(html, /Ready/);
        assert.match(html, /Go/);
        assert.doesNotMatch(html, /Bob|excluded message/);
    });
});

describe("HTML export text direction", () => {
    const messages = [{ type: "msg", sender: "שרה", text: "מה שלומך?", time: "09:03" }];

    test("defaults to left-to-right, as before", async () => {
        const html = await captureExport({ messages });
        assert.match(html, /<div class="ce-text" dir="ltr">/);
    });

    test("follows the Text Direction setting", async () => {
        assert.match(await captureExport({ messages, textDirection: "rtl" }), /<div class="ce-text" dir="rtl">/);
        assert.match(await captureExport({ messages, textDirection: "auto" }), /<div class="ce-text" dir="auto">/);
    });

    test("an unknown value falls back to left-to-right", async () => {
        const html = await captureExport({ messages, textDirection: "\"><script>" });
        assert.match(html, /<div class="ce-text" dir="ltr">/);
        assert.doesNotMatch(html, /dir="\\"><script>/);
    });
});

describe("single-file export (attachments embedded)", () => {
    async function captureEmbedded(options) {
        const createObjectURL = URL.createObjectURL;
        const revokeObjectURL = URL.revokeObjectURL;
        const previousDocument = globalThis.document;
        let capturedBlob;
        globalThis.document = { createElement: () => ({ style: {}, click() {} }), body: { appendChild() {}, removeChild() {} } };
        URL.createObjectURL = (blob) => { capturedBlob = blob; return "blob:chatlume-test"; };
        URL.revokeObjectURL = () => {};
        try {
            const result = await exportChatAsHTML({ embedAttachments: true, ...options });
            return { result, blob: capturedBlob, html: await capturedBlob.text() };
        } finally {
            globalThis.document = previousDocument;
            URL.createObjectURL = createObjectURL;
            URL.revokeObjectURL = revokeObjectURL;
        }
    }
    const entryOf = (bytes) => ({ getData: async () => new Blob([bytes]) });
    const failingEntry = { getData: async () => { throw new Error("damaged"); } };
    const dataUrls = (html) => [...html.matchAll(/data:([^;"]+);base64,([A-Za-z0-9+/=]*)/g)].map((m) => ({ mime: m[1], bytes: Buffer.from(m[2], "base64") }));
    const msg = (media, text = "") => ({ type: "msg", sender: "שרה", time: "09:00", text, media });

    test("each attachment is written once, as a data: URL, with no attachments/ folder", async () => {
        const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
        const { result, html, blob } = await captureEmbedded({
            messages: [msg([{ id: "p1", kind: "image", name: "IMG-1.jpg" }])],
            mediaStore: new Map([["p1", { entry: entryOf(photo), mime: "image/jpeg" }]])
        });
        assert.equal(result.attachmentCount, 1);
        assert.equal(result.failedCount, 0);
        assert.equal(blob.type, "text/html;charset=utf-8");
        const urls = dataUrls(html);
        assert.equal(urls.length, 1, "the picture is not repeated in a link");
        assert.equal(urls[0].mime, "image/jpeg");
        assert.deepEqual(urls[0].bytes, photo);
        assert.match(html, /<img class="ce-media-preview" src="data:image\/jpeg;base64,/);
        assert.doesNotMatch(html, /attachments\/|chatlume-embed-/);
        assert.match(html, /Attachments are embedded in this file \(1\)/);
    });

    test("video, voice notes and documents are embedded too", async () => {
        const { html } = await captureEmbedded({
            messages: [msg([
                { id: "v", kind: "video", name: "VID-1.mp4" },
                { id: "a", kind: "voice", name: "PTT-1.opus" },
                { id: "d", kind: "document", name: "דוח.pdf" }
            ])],
            mediaStore: new Map([
                ["v", { entry: entryOf(Buffer.from("video")), mime: "video/mp4" }],
                ["a", { entry: entryOf(Buffer.from("voice")), mime: "audio/ogg" }],
                ["d", { entry: entryOf(Buffer.from("%PDF-1.4")), mime: "application/pdf" }]
            ])
        });
        assert.deepEqual(dataUrls(html).map((u) => [u.mime, u.bytes.toString()]),
            [["video/mp4", "video"], ["audio/ogg", "voice"], ["application/pdf", "%PDF-1.4"]]);
        // Embedded players wait until they near the screen (preload "none").
        assert.match(html, /<video class="ce-media-preview" controls preload="none"><source src="data:video\/mp4;base64,/);
        assert.match(html, /<audio class="ce-media-audio" controls preload="none"><source src="data:audio\/ogg;base64,/);
        assert.match(html, /href="data:application\/pdf;base64,[^"]+" download="דוח.pdf"/);
    });

    test("a file larger than one encoding chunk comes through byte for byte", async () => {
        const big = Buffer.alloc(7 * 1024 * 1024 + 1);
        for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 9)) & 255;
        const { html } = await captureEmbedded({
            messages: [msg([{ id: "v", kind: "video", name: "VID-big.mp4" }])],
            mediaStore: new Map([["v", { entry: entryOf(big), mime: "video/mp4" }]])
        });
        const [url] = dataUrls(html);
        assert.equal(url.bytes.length, big.length);
        assert.ok(url.bytes.equals(big));
    });

    test("an unsafe MIME type is sent as plain bytes", async () => {
        const { html } = await captureEmbedded({
            messages: [msg([{ id: "x", kind: "document", name: "x.bin" }])],
            mediaStore: new Map([["x", { entry: entryOf(Buffer.from("x")), mime: "text/html\"><script>alert(1)</script>" }]])
        });
        assert.deepEqual(dataUrls(html).map((u) => u.mime), ["application/octet-stream"]);
        assert.doesNotMatch(html, /<script>alert/);
    });

    test("message text that looks like a placeholder is left alone", async () => {
        const { html } = await captureEmbedded({
            messages: [msg([{ id: "p", kind: "image", name: "a.jpg" }], "chatlume-embed-0000000000000000-1")],
            mediaStore: new Map([["p", { entry: entryOf(Buffer.from("img")), mime: "image/jpeg" }]])
        });
        assert.match(html, /chatlume-embed-0000000000000000-1/);
        assert.equal(dataUrls(html).length, 1);
    });

    test("a damaged attachment is skipped and counted; the rest still export", async () => {
        const { result, html } = await captureEmbedded({
            messages: [msg([{ id: "bad", kind: "image", name: "bad.jpg" }, { id: "ok", kind: "image", name: "ok.jpg" }])],
            mediaStore: new Map([
                ["bad", { entry: failingEntry, mime: "image/jpeg" }],
                ["ok", { entry: entryOf(Buffer.from("ok")), mime: "image/jpeg" }]
            ])
        });
        assert.equal(result.attachmentCount, 1);
        assert.equal(result.failedCount, 1);
        assert.equal(dataUrls(html).length, 1);
        assert.match(html, /bad\.jpg/, "the missing one still shows its name");
    });
});

describe("interactive features in the export", () => {
    const messages = [
        { type: "date", label: "15/01/2024" },
        { type: "msg", sender: "Eve", time: "09:00", text: "</script><script>alert(1)</script> and </SCRIPT >" },
        { type: "msg", sender: "Bob", time: "09:01", text: "", media: [{ id: "d", kind: "document", name: "a.pdf" }, { id: "x", kind: "missing", name: "IMG-1.jpg" }] }
    ];

    test("every export carries the features in exactly one inline <script>", async () => {
        const html = await captureExport({ messages });
        assert.equal((html.match(/<script\b/gi) || []).length, 1);
        assert.match(html, /<script>\(function chatlumeExportRuntime\(\)/);
        assert.match(html, /\}\)\(\);<\/script>\s*<main class="ce-list">/);
    });

    test("message text cannot open or close a script", async () => {
        const html = await captureExport({ messages });
        assert.equal((html.match(/<\/script/gi) || []).length, 1, "only the runtime's own closing tag");
        assert.match(html, /&lt;\/script&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    });

    test("the script loads nothing from anywhere", async () => {
        const html = await captureExport({ messages });
        const script = html.slice(html.indexOf("<script>"), html.indexOf("</script>"));
        assert.doesNotMatch(script, /\bfetch\(|XMLHttpRequest|import\(|new Worker|sendBeacon|https?:\/\//);
    });

    test("each attachment card says what kind it is, for the gallery", async () => {
        const html = await captureExport({ messages });
        assert.match(html, /<div class="ce-media" data-kind="document">/);
        assert.match(html, /<div class="ce-media" data-kind="missing">/);
    });
});

describe("export loading order", () => {
    test("the script comes before the messages, after the header", async () => {
        const html = await captureExport({ messages: [{ type: "msg", sender: "A", time: "1", text: "hi" }] });
        const script = html.indexOf("<script>");
        assert.ok(html.indexOf('<header class="ce-header">') < script);
        assert.ok(script < html.indexOf('<main class="ce-list">'));
    });
});
