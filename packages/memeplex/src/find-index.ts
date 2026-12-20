import { isUnspaced } from './find.js';

// The entries an index gives for a needle (`WordIndex.lookup`), or for anything
// else that narrows what is read: `count` is at least the number of entries,
// and `entries` finds them, distinct and ascending.
export interface Candidates {
    count: number;
    entries: () => Int32Array;
}

// An index from the words of search texts (find.ts) to the entries whose texts
// contain them, so that a search reads the entries that can match a query word
// instead of every entry. Entries are numbered from 0, and each word's entries
// are kept in ascending order. An index is never changed: `of` makes the next
// one from it.
//
// The index finds candidates only. For each needle `matcher` looks for (a
// space and a word, or a word of a script written without spaces), the
// entries it gives include every entry whose texts contain the needle, and a
// caller still tests each candidate with `matcher`, so a search finds what a
// test of every entry would find.
export class WordIndex {
    // For each character of a script written without spaces, the positions in
    // `words` of the words that contain it.
    private readonly byCharacter = new Map<string, Int32Array>();

    // `words` are the distinct words, sorted by UTF-16 code unit, as `<`
    // compares strings, and the entries of `words[i]` are `postings[starts[i]]`
    // up to `postings[starts[i + 1]]`.
    private constructor(
        readonly size: number,
        private readonly words: string[],
        private readonly starts: Int32Array,
        private readonly postings: Int32Array,
    ) {
        const lists = new Map<string, number[]>();

        for (const [place, word] of words.entries()) {
            if (!isUnspaced(word)) {
                continue;
            }
            for (const character of new Set(word)) {
                if (isUnspaced(character)) {
                    const list = lists.get(character);

                    if (list) {
                        list.push(place);
                    }
                    else {
                        lists.set(character, [place]);
                    }
                }
            }
        }
        for (const [character, list] of lists) {
            this.byCharacter.set(character, Int32Array.from(list));
        }
    }

    // The index of `size` entries made of the entries of `parts`, each of
    // which its `moved` gives the new number of, or -1 for an entry left out,
    // and of the `added` entries with their texts, each a series of words each
    // preceded by one space, as `searchTextOf` and `bodyText` make them. Each
    // `moved` keeps the order of the entries it keeps, no two entries are
    // given one number, and `added` is in ascending order. Only the added
    // texts are read: the words of the entries kept are taken from `parts`.
    static of(parts: { index: WordIndex; moved: Int32Array }[], size: number, added: { entry: number; texts: string[] }[]): WordIndex {
        const fresh = WordIndex.tokenized(added);
        const freshWords = fresh.words;
        const sources = [...parts.map(({ index }) => index.words), freshWords];
        const at = sources.map(() => 0);
        const words: string[] = [];
        const starts: number[] = [0];
        let postings = new Int32Array(parts.reduce((sum, { index }) => sum + index.postings.length, 0)
            + fresh.postings.length);
        let used = 0;
        let scratch: Int32Array = new Int32Array(0);

        for (;;) {
            let word: string | undefined;

            for (const [which, source] of sources.entries()) {
                if (at[which] < source.length && (word === undefined || source[at[which]] < word)) {
                    word = source[at[which]];
                }
            }
            if (word === undefined) {
                break;
            }

            const from = used;
            // Where each source's entries for the word begin: each run is ascending.
            const runs: number[] = [];

            for (const [which, { index, moved }] of parts.entries()) {
                const place = at[which];

                if (place < index.words.length && index.words[place] === word) {
                    runs.push(used);
                    for (let posting = index.starts[place]; posting < index.starts[place + 1]; posting++) {
                        const now = moved[index.postings[posting]];

                        if (now !== -1) {
                            postings[used++] = now;
                        }
                    }
                    at[which] += 1;
                }
            }
            if (at[parts.length] < freshWords.length && freshWords[at[parts.length]] === word) {
                const place = at[parts.length]++;

                runs.push(used);
                postings.set(fresh.postings.subarray(fresh.starts[place], fresh.starts[place + 1]), used);
                used += fresh.starts[place + 1] - fresh.starts[place];
            }
            scratch = WordIndex.mergeRuns(postings, runs, used, scratch);
            if (used > from) {
                words.push(word);
                starts.push(used);
            }
        }
        if (used < postings.length) {
            postings = postings.slice(0, used);
        }

        return new WordIndex(size, words, Int32Array.from(starts), postings);
    }

    // The words of `added` and the entries of each. A word is found without
    // making a string of it: by a hash of its characters in a table of the
    // words found so far, whose characters are kept one after another in
    // `pool`, where it is compared with the text it stands in.
    private static tokenized(added: { entry: number; texts: string[] }[]): { words: string[]; starts: Int32Array; postings: Int32Array } {
        // Each slot of `table` is a hash and one more than the word's number,
        // or 0 for none.
        let table = new Int32Array(4096);
        let pool = new Uint16Array(4096);
        let pooled = 0;
        let offsets = new Int32Array(1024);
        let lengths = new Int32Array(1024);
        let lastEntry = new Int32Array(1024);
        let counts = new Int32Array(1024);
        let found = 0;
        // Each entry's distinct words by number, entry after entry.
        let terms = new Int32Array(1024);
        let used = 0;
        const ends = new Int32Array(added.length);

        for (let which = 0; which < added.length; which++) {
            for (const text of added[which].texts) {
                // A text is a series of words each preceded by one space.
                for (let start = 1; start < text.length; start++) {
                    let end = start;
                    let hash = 0x811c9dc5 | 0;

                    for (; end < text.length; end++) {
                        const code = text.charCodeAt(end);

                        if (code === 32) {
                            break;
                        }
                        hash = Math.imul(hash ^ code, 0x01000193);
                    }

                    const length = end - start;
                    const mask = table.length - 2;
                    let slot = (hash << 1) & mask;
                    let id = -1;

                    for (let held = table[slot + 1]; held !== 0; held = table[slot + 1]) {
                        if (table[slot] === hash && lengths[held - 1] === length) {
                            const offset = offsets[held - 1];
                            let same = 0;

                            while (same < length && pool[offset + same] === text.charCodeAt(start + same)) {
                                same += 1;
                            }
                            if (same === length) {
                                id = held - 1;
                                break;
                            }
                        }
                        slot = (slot + 2) & mask;
                    }
                    if (id === -1) {
                        id = found++;
                        if (id === offsets.length) {
                            offsets = WordIndex.grown(offsets);
                            lengths = WordIndex.grown(lengths);
                            lastEntry = WordIndex.grown(lastEntry);
                            counts = WordIndex.grown(counts);
                        }
                        while (pooled + length > pool.length) {
                            const larger = new Uint16Array(pool.length * 2);

                            larger.set(pool);
                            pool = larger;
                        }
                        for (let at = 0; at < length; at++) {
                            pool[pooled + at] = text.charCodeAt(start + at);
                        }
                        offsets[id] = pooled;
                        lengths[id] = length;
                        lastEntry[id] = -1;
                        pooled += length;
                        table[slot] = hash;
                        table[slot + 1] = id + 1;
                        if (found * 4 > table.length) {
                            const before = table;

                            table = new Int32Array(before.length * 2);
                            for (let each = 0; each < before.length; each += 2) {
                                if (before[each + 1] !== 0) {
                                    let free = (before[each] << 1) & (table.length - 2);

                                    while (table[free + 1] !== 0) {
                                        free = (free + 2) & (table.length - 2);
                                    }
                                    table[free] = before[each];
                                    table[free + 1] = before[each + 1];
                                }
                            }
                        }
                    }
                    if (lastEntry[id] !== which) {
                        lastEntry[id] = which;
                        counts[id] += 1;
                        if (used === terms.length) {
                            terms = WordIndex.grown(terms);
                        }
                        terms[used++] = id;
                    }
                    start = end;
                }
            }
            ends[which] = used;
        }

        const names = Array.from({ length: found }, (_, id) => WordIndex.text(pool.subarray(offsets[id], offsets[id] + lengths[id])));
        const ids = new Map(names.map((name, id) => [name, id]));
        // The default order of strings is by UTF-16 code unit, as `<` compares them.
        const words = [...names].sort();
        const rank = new Int32Array(found);
        const starts = new Int32Array(found + 1);

        for (const [place, word] of words.entries()) {
            const id = ids.get(word)!;

            rank[id] = place;
            starts[place + 1] = starts[place] + counts[id];
        }

        const next = starts.slice(0, found);
        const postings = new Int32Array(used);

        for (let which = 0, at = 0; which < added.length; which++) {
            for (; at < ends[which]; at++) {
                postings[next[rank[terms[at]]]++] = added[which].entry;
            }
        }

        return { words, starts, postings };
    }

    // The string of UTF-16 code units `units`, a few thousand at a time.
    private static text(units: Uint16Array): string {
        let text = '';

        for (let at = 0; at < units.length; at += 4096) {
            text += String.fromCharCode(...units.subarray(at, at + 4096));
        }

        return text;
    }

    // A copy of `array` twice as long.
    private static grown(array: Int32Array): Int32Array<ArrayBuffer> {
        const grown = new Int32Array(array.length * 2);

        grown.set(array);
        return grown;
    }

    // Merges the ascending runs of `postings` that begin at `runs` and end at
    // `end` into one ascending run, in place, with `scratch` as room to work,
    // and returns `scratch`, made larger if it had to be.
    private static mergeRuns(postings: Int32Array, runs: number[], end: number, scratch: Int32Array): Int32Array {
        while (runs.length > 1) {
            const from = runs[runs.length - 2];
            const middle = runs[runs.length - 1];

            if (scratch.length < middle - from) {
                scratch = new Int32Array(Math.max(middle - from, scratch.length * 2));
            }
            scratch.set(postings.subarray(from, middle));

            let left = 0;
            let right = middle;
            let out = from;

            while (left < middle - from && right < end) {
                postings[out++] = scratch[left] < postings[right] ? scratch[left++] : postings[right++];
            }
            while (left < middle - from) {
                postings[out++] = scratch[left++];
            }
            runs.pop();
        }

        return scratch;
    }

    // The entries whose texts may contain `needle`: how many places in the
    // index name them, which is at least how many entries there are, and the
    // entries themselves, distinct and ascending, which are found only when
    // asked for. A needle that begins with a space is a word at the start of
    // a word: the words that begin with it are one run of the sorted words.
    // Any other needle is a word of a script written without spaces, which
    // matches anywhere in a word: the words that contain it all contain its
    // rarest such character.
    lookup(needle: string): Candidates {
        const runs: [number, number][] = [];

        if (needle.startsWith(' ')) {
            const prefix = needle.slice(1);
            const from = this.lowerBound(prefix);
            let to = from;
            let end = this.words.length;

            while (to < end) {
                const middle = (to + end) >>> 1;

                if (this.words[middle].startsWith(prefix)) {
                    to = middle + 1;
                }
                else {
                    end = middle;
                }
            }
            runs.push([from, to]);
        }
        else {
            let rarest: Int32Array | undefined;

            for (const character of needle) {
                if (isUnspaced(character)) {
                    const list = this.byCharacter.get(character) ?? new Int32Array(0);

                    if (!rarest || list.length < rarest.length) {
                        rarest = list;
                    }
                }
            }
            for (const place of rarest ?? []) {
                if (this.words[place].includes(needle)) {
                    runs.push([place, place + 1]);
                }
            }
        }

        const count = runs.reduce((sum, [from, to]) => sum + this.starts[to] - this.starts[from], 0);

        return {
            count,
            entries: () => {
                if (runs.length === 1 && runs[0][1] - runs[0][0] === 1) {
                    return this.postings.subarray(this.starts[runs[0][0]], this.starts[runs[0][1]]);
                }

                const found = new Int32Array(count);
                let at = 0;

                for (const [from, to] of runs) {
                    found.set(this.postings.subarray(this.starts[from], this.starts[to]), at);
                    at += this.starts[to] - this.starts[from];
                }

                return this.ascending(found);
            },
        };
    }

    // The position of the first word that is not less than `word`.
    private lowerBound(word: string): number {
        let from = 0;
        let to = this.words.length;

        while (from < to) {
            const middle = (from + to) >>> 1;

            if (this.words[middle] < word) {
                from = middle + 1;
            }
            else {
                to = middle;
            }
        }

        return from;
    }

    // The distinct entries of `found`, ascending. Many are marked in a table
    // of every entry rather than sorted.
    private ascending(found: Int32Array): Int32Array {
        if (found.length * 8 < this.size) {
            const sorted = Int32Array.from(found).sort();
            let kept = 0;

            for (let at = 0; at < sorted.length; at++) {
                if (kept === 0 || sorted[at] !== sorted[kept - 1]) {
                    sorted[kept++] = sorted[at];
                }
            }

            return sorted.subarray(0, kept);
        }

        const marked = new Uint8Array(this.size);
        let count = 0;

        for (const entry of found) {
            if (marked[entry] === 0) {
                marked[entry] = 1;
                count += 1;
            }
        }

        const result = new Int32Array(count);

        for (let entry = 0, at = 0; at < count; entry++) {
            if (marked[entry] === 1) {
                result[at++] = entry;
            }
        }

        return result;
    }
}
