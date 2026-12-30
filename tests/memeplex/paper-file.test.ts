// What a paper's PDF or source file is, by the shared vectors that
// python/keymaster/tests/test_memeplex_paper_file.py also runs, so that both
// Keymasters and the Memepool service decide a file's type the same way.
import { readFileSync } from 'node:fs';
import { paperFileType } from '@didcid/memeplex';
import type { PaperFile } from '@didcid/memeplex';

interface Case { name: string; kind: PaperFile; base64: string; type: string | null }

const { cases } = JSON.parse(readFileSync('tests/fixtures/memeplex-paper-file-vectors.json', 'utf8')) as { cases: Case[] };

describe('a paper\'s file', () => {
    it.each(cases.map(each => [each.name, each] as const))('%s', (_name, { kind, base64, type }) => {
        expect(paperFileType(kind, Buffer.from(base64, 'base64')) ?? null).toBe(type);
    });

    it('is no file at all when empty', () => {
        expect(paperFileType('pdf', new Uint8Array())).toBeUndefined();
        expect(paperFileType('source', new Uint8Array())).toBe('application/x-tex');
    });
});
