import remarkParse from 'remark-parse';
import { unified } from 'unified';

// Mentions: docs/plans/memeplex-1436.md, "Mentions".
//
// A user is mentioned in a text by a link whose words begin with `@` and whose
// address is their DID, `[@alice](did:cid:…)`. The pages write such a link for
// an address typed as `@alice@example.org`, or as `@alice` for an address at
// the site's own domain, when the object is published, so that the text names
// the DID the address had then and every reader sees the same link. A typed
// address whose domain gives no DID is left as it was typed.
//
// The object's `mentions` lists the DIDs those links name, which is what tells
// each user.

// At most this many users in one object, as the schemas allow.
export const MENTION_LIMIT = 16;

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
// `@`, a name, and a domain or none. What comes before the `@` must not be part
// of a word or an address, so that `bob@example.org` is no mention, nor a
// backslash, which escapes it. What comes after must not continue the address,
// so that `@alice@other` is not read as `@alice`.
const TYPED = /(^|[^\p{L}\p{N}@._+\\-])@([A-Za-z0-9._+-]+(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?)(?![\p{L}\p{N}@_+\\-])/gu;

// The parse finds code and links, where `@` is no mention. GFM is left out,
// since it would read `alice@example.org` as an email link.
const parser = unified().use(remarkParse);

interface Node {
    type: string;
    value?: string;
    url?: string;
    children?: Node[];
    position?: { start: { offset?: number }; end: { offset?: number } };
}

function walk(node: Node, visit: (node: Node) => boolean): void {
    if (visit(node)) {
        for (const child of node.children ?? []) {
            walk(child, visit);
        }
    }
}

// The addresses typed in a text, each with where it is in the text: in text
// that is shown as written, not in code, a link or an image. The source of a
// text node is read, not its words, so that each address found is where it
// was typed; one with a backslash before its `@`, `\@alice`, is not a mention.
export function typedMentions(text: string): { start: number; end: number; address: string }[] {
    const found: { start: number; end: number; address: string }[] = [];

    walk(parser.parse(text) as Node, node => {
        if (['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'html', 'definition'].includes(node.type)) {
            return false;
        }
        if (node.type === 'text' && node.value !== undefined) {
            const from = node.position?.start.offset;
            const to = node.position?.end.offset;

            if (from === undefined || to === undefined) {
                return false;
            }
            for (const match of text.slice(from, to).matchAll(TYPED)) {
                // A full stop after a name ends the sentence, not the name.
                const address = match[2].replace(/\.+$/, '');

                if (/^[A-Za-z0-9]/.test(address)) {
                    const start = from + match.index! + match[1].length;

                    found.push({ start, end: start + 1 + address.length, address });
                }
            }
        }

        return true;
    });

    return found;
}

// The text with each typed address that `owner` gives a DID for written as a
// link to that DID. Each address is asked about once.
export async function linkMentions(text: string, owner: (address: string) => Promise<string | undefined>): Promise<string> {
    const typed = typedMentions(text);
    const asked = new Map<string, Promise<string | undefined>>();

    for (const { address } of typed) {
        const key = address.toLowerCase();

        if (!asked.has(key)) {
            asked.set(key, owner(key));
        }
    }

    const owners = new Map(await Promise.all([...asked].map(async ([key, did]) => [key, await did] as const)));
    let linked = text;

    for (const { start, end, address } of [...typed].reverse()) {
        const did = owners.get(address.toLowerCase());

        if (did && DID.test(did)) {
            linked = `${linked.slice(0, start)}[@${address}](${did})${linked.slice(end)}`;
        }
    }

    return linked;
}

// The words of a link, as written.
function wordsOf(node: Node): string {
    return node.value ?? (node.children ?? []).map(wordsOf).join('');
}

// The DIDs a text mentions, each once, in the order they first appear: those
// of its links whose words begin with `@`, including reference links, whose
// address is in a definition.
export function mentionsIn(text: string): string[] {
    const found = new Set<string>();
    const tree = parser.parse(text) as Node;
    const defined = new Map<string, string>();

    walk(tree, node => {
        if (node.type === 'definition' && node.url) {
            const key = (node as Node & { identifier?: string }).identifier;

            if (key !== undefined && !defined.has(key)) {
                defined.set(key, node.url);
            }
        }

        return true;
    });
    walk(tree, node => {
        const url = node.type === 'linkReference' ? defined.get((node as Node & { identifier?: string }).identifier ?? '') : node.type === 'link' ? node.url : undefined;

        if (url && DID.test(url) && wordsOf(node).startsWith('@')) {
            found.add(url);
        }

        return !['code', 'inlineCode'].includes(node.type);
    });

    return [...found];
}

const MENTIONING = ['post', 'paper', 'reply'];

// An object as it is to be published: each address typed in its `text` or its
// `body` linked to its DID, and `mentions` listing the DIDs those name. An
// object that keeps its body by reference (`content` with no `body`) keeps
// the mentions it has, since they were taken from that body. More than
// MENTION_LIMIT users is refused.
export async function mentioning(object: Record<string, unknown>, owner: (address: string) => Promise<string | undefined>): Promise<Record<string, unknown>> {
    if (!MENTIONING.includes(object.kind as string)) {
        return object;
    }

    const changed: Record<string, unknown> = { ...object };
    const found: string[] = [];

    for (const field of ['text', 'body']) {
        if (typeof changed[field] === 'string') {
            changed[field] = await linkMentions(changed[field] as string, owner);
            found.push(...mentionsIn(changed[field] as string));
        }
    }

    const kept = changed.content !== undefined && typeof changed.body !== 'string' && Array.isArray(object.mentions)
        ? object.mentions.filter((each): each is string => typeof each === 'string')
        : [];
    const mentions = [...new Set([...found, ...kept])];

    if (mentions.length > MENTION_LIMIT) {
        throw new Error(`A publication can mention at most ${MENTION_LIMIT} users, and this one mentions ${mentions.length}.`);
    }
    delete changed.mentions;

    return mentions.length > 0 ? { ...changed, mentions } : changed;
}
