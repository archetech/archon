import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// PDF.js reads its image decoders, character maps, standard fonts and colour
// profile by name from a directory of each (`src/pdf.ts`), so they are copied
// under `pdfjs/<version>/` with their own names. The version is in the path
// because the service tells a browser to keep the pages' files for good. Its
// script engine (`quickjs-*`) is left out, since the pages run no script in a PDF.
const PDFJS = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
const PDFJS_VERSION = (JSON.parse(readFileSync(join(PDFJS, 'package.json'), 'utf8')) as { version: string }).version;
const PDFJS_DATA = ['wasm', 'cmaps', 'standard_fonts', 'iccs'];

function pdfjsData(): Plugin {
    return {
        name: 'pdfjs-data',
        apply: 'build',
        generateBundle() {
            for (const kind of PDFJS_DATA) {
                for (const name of readdirSync(join(PDFJS, kind))) {
                    if (!name.startsWith('quickjs')) {
                        this.emitFile({ type: 'asset', fileName: `pdfjs/${PDFJS_VERSION}/${kind}/${name}`, source: readFileSync(join(PDFJS, kind, name)) });
                    }
                }
            }
        },
    };
}

// The pages are served under whatever path the node gives them, so their own
// files are found relative to the page.
export default defineConfig({
    base: './',
    plugins: [react(), pdfjsData()],
});
