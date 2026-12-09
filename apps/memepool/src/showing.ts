// What plays or is shown on the page: a recording, or a PDF shown in the page.
// One at a time: playing a recording or showing a PDF stops whatever played
// or was shown before, so two recordings do not play over each other and a
// page holds one PDF at a time.
let active: { owner: unknown; stop: () => void } | undefined;

// Makes `owner` what plays or is shown, stopping another first.
export function showOnly(owner: unknown, stop: () => void) {
    if (active && active.owner !== owner) {
        active.stop();
    }
    active = { owner, stop };
}

// `owner` was stopped or put away and is no longer what plays or is shown.
export function shownNoLonger(owner: unknown) {
    if (active?.owner === owner) {
        active = undefined;
    }
}

// Stops what plays or is shown, if anything. A view that hides what it was
// shown in, without unmounting it, calls this, since the reader can no longer
// reach its controls.
export function pausePlaying() {
    const stopping = active;

    active = undefined;
    stopping?.stop();
}
