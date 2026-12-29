import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';

// An image an author embedded, as the viewer shows it: where it is served from
// and the words the author gave it, which are its alt text.
export interface Viewed {
    src: string;
    alt: string;
}

// The images open in the viewer and which of them is shown; nothing while it
// is closed. There is one viewer for the page, mounted once (`ImageViewer`).
let open: { images: Viewed[]; at: number; opener: Element | null } | null = null;
const listeners = new Set<() => void>();

// Set while the viewer goes back over the history entry it added, so that the
// `popstate` this causes is not taken by the pages for the reader going back.
let leaving = false;

const changed = () => listeners.forEach(listener => listener());

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

// History entries the viewer adds are marked, so that closing it goes back
// over its own entry and no other.
const MARK = 'memepoolImageViewer';

// Opens the viewer at `images[at]`. It adds a history entry at the same
// address, so that the browser's Back button closes it and leaves the reader
// where they were.
export function viewImages(images: Viewed[], at: number) {
    if (!images[at]) {
        return;
    }
    stopWatching();
    if (!open) {
        window.history.pushState({ [MARK]: true }, '', window.location.href);
    }
    open = { images, at, opener: open?.opener ?? document.activeElement };
    changed();
}

// What a set of images the viewer moves between is drawn in: a text, or a
// collection's contents.
const SET = '.markdown, nav.contents';

// Opens the viewer at the image of `button`, with every image of the same
// text or the same collection's contents, in the order they are shown. A
// card's images are a text of their own. A heading of the contents that is
// folded does not render what is under it, so its images are left out. Any
// other image, such as a thumbnail in a list, is shown alone.
//
// The set is read again whenever what it is drawn in changes while the viewer
// is open, so that an image that appears later, such as a collection's
// thumbnail whose image was still being looked up, joins it in its place.
export function viewFrom(button: HTMLElement) {
    const set = button.closest(SET);
    const buttons = set ? imagesIn(set) : [button];

    viewImages(buttons.map(viewedOf), Math.max(0, buttons.indexOf(button)));
    if (set && open) {
        let shown = buttons;

        watching = new MutationObserver(() => {
            const current = shown[open?.at ?? -1];
            const now = imagesIn(set);
            // Where the button shown is gone, as while its image is looked up
            // again, the viewer stays at the same place in the set.
            const kept = current ? now.indexOf(current) : -1;
            const at = kept >= 0 ? kept : Math.min(open?.at ?? 0, now.length - 1);
            const images = now.map(viewedOf);

            if (!open || at < 0 || (now.length === shown.length
                && now.every((each, index) => each === shown[index] && images[index].src === open!.images[index].src && images[index].alt === open!.images[index].alt))) {
                return;
            }
            shown = now;
            open = { ...open, images, at };
            changed();
        });
        // An image can also change in place, when a button is kept and given
        // another image.
        watching.observe(set, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-src', 'data-alt'] });
    }
}

// The images drawn in a set, in the order they are shown.
const imagesIn = (set: Element) => [...set.querySelectorAll<HTMLElement>('.viewable')].filter(each => each.closest(SET) === set);

const viewedOf = (button: HTMLElement): Viewed => ({ src: button.dataset.src ?? '', alt: button.dataset.alt ?? '' });

// Watches the set the open viewer was opened in, while it is open.
let watching: MutationObserver | null = null;

function stopWatching() {
    watching?.disconnect();
    watching = null;
}

function step(by: number) {
    if (open && open.images[open.at + by]) {
        open = { ...open, at: open.at + by };
        changed();
    }
}

// Closes the viewer. Unless the reader went back, which already took the
// viewer's history entry away, it goes back over that entry. The focus goes
// back to what opened it once the page is no longer inert (`Shown`).
function close(wentBack = false) {
    if (!open) {
        return;
    }

    open = null;
    stopWatching();
    changed();

    if (!wentBack && (window.history.state as Record<string, unknown> | null)?.[MARK]) {
        leaving = true;
        window.history.back();
    }
}

// How far a touch has to move to count as a swipe, in CSS pixels.
const SWIPE = 50;

// The viewer, over the whole page: the image as large as the window allows,
// uncropped, on a dark backdrop. The page behind it is inert. It closes with
// its Close button, Escape, a click or tap outside the image, a swipe up or
// down, or the browser's Back button. With more than one image, its arrows,
// the Left and Right keys and a swipe sideways move between them. The image's
// alt text is shown on asking, under ALT.
export function ImageViewer() {
    const viewed = useSyncExternalStore(subscribe, () => open);

    // The viewer's `popstate` listener comes before the pages' own, since it
    // listens in the capture phase, and keeps from them a going back that only
    // closes the viewer.
    useEffect(() => {
        const back = (event: PopStateEvent) => {
            if (leaving || open) {
                event.stopImmediatePropagation();
            }
            if (leaving) {
                leaving = false;
            }
            else if (open) {
                close(true);
            }
        };

        window.addEventListener('popstate', back, { capture: true });

        // Without a viewer mounted, nothing is open.
        return () => {
            window.removeEventListener('popstate', back, { capture: true });
            open = null;
            stopWatching();
            leaving = false;
        };
    }, []);

    return viewed ? <Shown images={viewed.images} at={viewed.at} opener={viewed.opener} /> : null;
}

function Shown({ images, at, opener }: { images: Viewed[]; at: number; opener: Element | null }) {
    const box = useRef<HTMLDivElement>(null);
    const [host] = useState(() => document.createElement('div'));
    const [described, setDescribed] = useState<number | null>(null);
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    const touch = useRef<{ x: number; y: number } | null>(null);
    const image = images[at];
    const many = images.length > 1;

    useLayoutEffect(() => {
        document.body.appendChild(host);

        const quieted = [...document.body.children].filter(each => each !== host && !each.hasAttribute('inert'));
        const overflow = document.documentElement.style.overflow;

        quieted.forEach(each => each.setAttribute('inert', ''));
        document.documentElement.style.overflow = 'hidden';
        box.current?.querySelector<HTMLElement>('.viewer-close')?.focus();

        // A browser does not focus an element in an inert page, so the focus
        // goes back to what opened the viewer only after the page is no
        // longer inert.
        return () => {
            quieted.forEach(each => each.removeAttribute('inert'));
            document.documentElement.style.overflow = overflow;
            host.remove();

            if (opener instanceof HTMLElement && opener.isConnected) {
                opener.focus();
            }
        };
    }, [host, opener]);

    // At the first or last image its arrow goes away, as on x.com. Where that
    // arrow had the focus, the focus would leave the viewer, so it goes to
    // the other arrow, or to Close.
    useLayoutEffect(() => {
        const viewer = box.current;

        if (viewer && !viewer.contains(document.activeElement)) {
            (viewer.querySelector<HTMLElement>('.viewer-step') ?? viewer.querySelector<HTMLElement>('.viewer-close'))?.focus();
        }
    }, [at]);

    const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
        }
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            step(event.key === 'ArrowLeft' ? -1 : 1);
        }
        else if (event.key === 'Tab') {
            const controls = [...box.current!.querySelectorAll<HTMLElement>('button')];
            const now = controls.indexOf(document.activeElement as HTMLElement);

            event.preventDefault();
            controls[(now + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
        }
    };

    // A click anywhere but on the image or a control closes the viewer.
    const clicked = (event: MouseEvent<HTMLDivElement>) => {
        if (!(event.target as Element).closest('img, button, .viewer-alt-text')) {
            close();
        }
    };

    const pressed = (event: PointerEvent<HTMLDivElement>) => {
        touch.current = event.pointerType === 'mouse' ? null : { x: event.clientX, y: event.clientY };
    };

    const lifted = (event: PointerEvent<HTMLDivElement>) => {
        const from = touch.current;

        touch.current = null;
        if (!from) {
            return;
        }

        const dx = event.clientX - from.x;
        const dy = event.clientY - from.y;

        if (Math.abs(dx) >= SWIPE && Math.abs(dx) > Math.abs(dy)) {
            step(dx < 0 ? 1 : -1);
        }
        else if (Math.abs(dy) >= SWIPE && Math.abs(dy) > Math.abs(dx)) {
            close();
        }
    };

    const label = many ? `Image ${at + 1} of ${images.length}` : 'Image';

    return createPortal(
        <div
            ref={box}
            className="viewer"
            role="dialog"
            aria-modal="true"
            aria-label={label}
            onKeyDown={keyed}
            onClick={clicked}
            onPointerDown={pressed}
            onPointerUp={lifted}
            onPointerCancel={() => { touch.current = null; }}
        >
            <button className="viewer-close" aria-label="Close" title="Close" onClick={() => close()}>×</button>
            {many && <span className="viewer-count" aria-hidden="true">{at + 1} / {images.length}</span>}
            {many && at > 0 && (
                <button className="viewer-step viewer-previous" aria-label="Previous image" title="Previous image" onClick={() => step(-1)}>‹</button>
            )}
            {failed.has(image.src)
                ? <p className="viewer-failed">This image cannot be shown.</p>
                : <img key={image.src} src={image.src} alt={image.alt} onError={() => setFailed(known => new Set(known).add(image.src))} />}
            {many && at < images.length - 1 && (
                <button className="viewer-step viewer-next" aria-label="Next image" title="Next image" onClick={() => step(1)}>›</button>
            )}
            {image.alt && (
                <button
                    className="viewer-alt"
                    aria-expanded={described === at}
                    aria-label="Alt text"
                    title="Alt text"
                    onClick={() => setDescribed(shown => (shown === at ? null : at))}
                >
                    ALT
                </button>
            )}
            {image.alt && described === at && <p className="viewer-alt-text">{image.alt}</p>}
        </div>,
        host,
    );
}
