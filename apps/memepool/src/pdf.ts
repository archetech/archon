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
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

export interface Pdf {
    pages: number;
    // Draws a page, counted from 1, into a canvas at a width in CSS pixels.
    draw(page: number, canvas: HTMLCanvasElement, width: number): Promise<void>;
    // Stops every read and drawing, and lets the document go.
    close(): void;
}

export async function openPdf(address: string): Promise<Pdf> {
    const task = getDocument({
        url: address,
        disableAutoFetch: true,
        disableStream: true,
        enableXfa: false,
        // The pages serve neither the WebAssembly decoders nor PDF.js's fonts and
        // character maps: images are decoded in JavaScript, and a font that is
        // not embedded is drawn with a system font.
        useWasm: false,
    });

    try {
        const document = await task.promise;

        return {
            pages: document.numPages,
            async draw(number, canvas, width) {
                const page = await document.getPage(number);
                const ratio = window.devicePixelRatio || 1;
                const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * ratio });

                canvas.width = Math.floor(viewport.width);
                canvas.height = Math.floor(viewport.height);
                await page.render({ canvas, viewport }).promise;
            },
            close: () => { void task.destroy(); },
        };
    }
    catch (error) {
        void task.destroy();
        throw error;
    }
}
