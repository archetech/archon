import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { closeDrafts } from '../drafts';

// Testing Library cleans up by itself only with jest-style globals, which this
// configuration does not inject.
afterEach(async () => {
    cleanup();
    // Each test starts at the pages' own address, whatever the last one went to.
    window.history.replaceState(null, '', '/');
    // And with the title the service writes at that address, whatever the last one gave the tab.
    document.title = 'Memepool';
    localStorage.clear();
    // And with no drafts: what the last one wrote as it closed is written first.
    await new Promise(settled => setTimeout(settled, 0));
    await closeDrafts();
    globalThis.indexedDB = new IDBFactory();
});
