// A PDF read with PDF.js, which draws its pages to canvas. This module is
// loaded only when a reader first asks to view a PDF, since PDF.js is large.
//
// A PDF is a stranger's file, so it is never shown as a document: its bytes
// are read from the node as `application/octet-stream`, and PDF.js runs none
// of its scripts (only PDF.js's own viewer, which the pages do not use, can).
// Pages are drawn to canvas alone, with no annotation or text layer, so a
// link in the PDF is drawn and cannot be followed.
//
// The node answers byte ranges, so PDF.js reads what each page needs, as the
// page is drawn, and reads nothing ahead.
//
// PDF.js's image decoders, character maps, standard fonts and colour profile
// are served with the pages under `pdfjs/<version>/` (`vite.config.ts`), and
// PDF.js reads one only for a PDF that needs it. The version is in the path
// because a browser keeps the pages' files for good.
import { GlobalWorkerOptions, getDocument, version } from 'pdfjs-dist';
import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

// Where PDF.js's files of a kind are, relative to this module's own chunk.
// The base is named apart, or Vite takes the address for one of its own assets.
const chunk = import.meta.url;
const served = (kind: string) => new URL(`../pdfjs/${version}/${kind}/`, chunk).href;

export interface Pdf {
    pages: number;
    // Draws a page, counted from 1, into a canvas at a width in CSS pixels.
    // `cancel` stops the drawing, after which `done` fails, and lets go of
    // what PDF.js holds for the page.
    draw(page: number, canvas: HTMLCanvasElement, width: number): { done: Promise<void>; cancel: () => void };
    // Stops every read and drawing, and lets the document go.
    close(): void;
}

export async function openPdf(address: string): Promise<Pdf> {
    const task = getDocument({
        url: address,
        disableAutoFetch: true,
        disableStream: true,
        enableXfa: false,
        wasmUrl: served('wasm'),
        cMapUrl: served('cmaps'),
        standardFontDataUrl: served('standard_fonts'),
        iccUrl: served('iccs'),
    });

    try {
        const document = await task.promise;

        return {
            pages: document.numPages,
            draw(number, canvas, width) {
                let cancelled = false;
                let rendering: RenderTask | undefined;
                let held: PDFPageProxy | undefined;
                const done = document.getPage(number).then(page => {
                    held = page;
                    if (cancelled) {
                        page.cleanup();
                        throw new Error('Cancelled');
                    }

                    const ratio = window.devicePixelRatio || 1;
                    const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * ratio });

                    canvas.width = Math.floor(viewport.width);
                    canvas.height = Math.floor(viewport.height);
                    rendering = page.render({ canvas, viewport });

                    return rendering.promise;
                });

                return { done, cancel: () => {
                    cancelled = true;
                    rendering?.cancel();
                    // A page whose drawing is cancelled is let go once the cancellation is done.
                    void (rendering?.promise ?? Promise.resolve()).catch(() => undefined).then(() => held?.cleanup());
                } };
            },
            close: () => { void task.destroy(); },
        };
    }
    catch (error) {
        void task.destroy();
        throw error;
    }
}
