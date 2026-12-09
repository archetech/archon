import { useEffect, useRef, useState } from 'react';
import type { Pdf } from './pdf';
import { showOnly, shownNoLonger } from './showing';

// A PDF shown in the page, below what offered it, with Close. It is read from
// `address` when it is shown, and nothing before: what offers it mounts it
// only when the reader asks. Opening it closes any other PDF shown and pauses
// any recording that plays, as Play does. `onClose` is told whether the
// reader closed it, or it was closed because something else was shown.
//
// Each page is drawn when it comes into view, so a long PDF is read a page
// at a time as the reader scrolls.
export default function PdfView({ address, name, onClose }: { address: string; name: string; onClose: (byReader: boolean) => void }) {
    const [pdf, setPdf] = useState<Pdf | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const close = useRef(onClose);

    close.current = onClose;

    useEffect(() => {
        const owner = {};

        showOnly(owner, () => close.current(false));

        return () => shownNoLonger(owner);
    }, []);

    useEffect(() => {
        let current = true;
        let opened: Pdf | undefined;

        setPdf(undefined);
        setFailed(false);
        import('./pdf')
            .then(({ openPdf }) => openPdf(address))
            .then(
                found => {
                    if (current) {
                        opened = found;
                        setPdf(found);
                    }
                    else {
                        found.close();
                    }
                },
                () => { if (current) setFailed(true); },
            );

        return () => {
            current = false;
            opened?.close();
        };
    }, [address]);

    return (
        // A click in it is not a click on the publication it is in, which would open it.
        <div className="pdf-view" role="region" aria-label={name} onClick={event => event.stopPropagation()}>
            <button type="button" onClick={() => onClose(true)} aria-label={`Close ${name}`}>Close</button>
            {failed
                ? <p className="muted">This PDF cannot be shown here.</p>
                : !pdf
                    ? <p className="muted">Reading the PDF.</p>
                    : Array.from({ length: pdf.pages }, (_, index) => <PdfPage key={index} pdf={pdf} page={index + 1} onFailed={() => setFailed(true)} />)}
        </div>
    );
}

// One page, drawn while it is near the view. A page that moves away is let go,
// its canvas emptied, so that only the pages near the view hold their pixels,
// and it keeps its size so that nothing below it moves. It is drawn again when
// it comes back.
function PdfPage({ pdf, page, onFailed }: { pdf: Pdf; page: number; onFailed: () => void }) {
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
    // The page's width to its height, once it was drawn.
    const [shape, setShape] = useState<string | undefined>(undefined);
    const failed = useRef(onFailed);

    failed.current = onFailed;

    useEffect(() => {
        const element = canvas.current;

        if (typeof IntersectionObserver === 'undefined' || !element) {
            return;
        }

        const watcher = new IntersectionObserver(entries => setNear(entries[entries.length - 1].isIntersecting), { rootMargin: '100% 0px' });

        watcher.observe(element);

        return () => watcher.disconnect();
    }, []);

    useEffect(() => {
        const element = canvas.current;

        if (!near || !element) {
            return;
        }

        let current = true;
        const drawing = pdf.draw(page, element, element.clientWidth || 800);

        drawing.done.then(
            () => { if (current) setShape(`${element.width} / ${element.height}`); },
            () => { if (current) failed.current(); },
        );

        return () => {
            current = false;
            drawing.cancel();
            element.width = 0;
            element.height = 0;
        };
    }, [near, pdf, page]);

    return (
        <canvas
            ref={canvas}
            className={shape ? 'pdf-page' : 'pdf-page waiting'}
            style={shape ? { aspectRatio: shape } : undefined}
            role="img"
            aria-label={`Page ${page} of ${pdf.pages}`}
        />
    );
}
