import type { Route } from './route';

// The title of the browser tab for each page, the same as the service writes
// into the head of the page it serves at that address (`headOf` in
// `services/memepool/src/pages.ts`), so that a page reached by a click and the
// same page loaded by its address have one title. The pages use none of the
// repository's packages, so the rules are written here a second time, and
// `tests/fixtures/memepool-titles.json` is run against both.

// The site's name, which the service gives every page as its `og:site_name`.
export const SITE = 'Memepool';

// The longest title and the longest name, in characters, before each is cut.
const TITLE_LENGTH = 90;
const NAME_LENGTH = 60;
// How much of a title or name is read at all.
const READ = 4000;

// A text cut to a number of characters, at a space where there is one near.
export function short(text: string, most: number): string {
    const letters = Array.from(text);

    if (letters.length <= most) {
        return text;
    }

    const cut = letters.slice(0, most - 1).join('');
    const space = cut.lastIndexOf(' ');

    return `${(space > most * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// A title or name as written: plain text, of which only what cannot be
// printed, with every run of space, becomes one space. Nothing in it is read
// as Markdown.
export function plain(value: unknown): string {
    return typeof value === 'string' ? value.slice(0, READ).replace(/[\p{Cc}\s]+/gu, ' ').trim() : '';
}

// What is known of what a page shows: a publication's or a published feed's
// title, and the name its author gives itself, or an author's name.
export interface About {
    title?: unknown;
    name?: unknown;
}

// The tab's title for a route. `about` is undefined while what the page shows
// is being read, and where nothing can be said of it, which gives the site's
// name, as the service's page does when it cannot describe the address.
export function tabTitle(route: Route, about?: About): string {
    if (route === null || 'timeline' in route) {
        return SITE;
    }
    if ('search' in route) {
        return `Search ${SITE}`;
    }
    if ('tag' in route) {
        return `Tagged on ${SITE}`;
    }
    if ('wallet' in route) {
        return 'Get an Archon wallet';
    }
    if ('notifications' in route) {
        return 'Notifications';
    }
    if ('saved' in route) {
        return 'Saved';
    }
    if ('settings' in route) {
        return 'Settings';
    }
    if ('admin' in route) {
        return 'Admin';
    }
    if ('feed' in route) {
        return 'Feed';
    }
    if (!about) {
        return SITE;
    }

    const title = plain(about.title);
    const name = plain(about.name);

    if ('published' in route) {
        return `${title ? short(title, TITLE_LENGTH) : 'A feed'} on ${SITE}`;
    }
    if ('author' in route) {
        return `${name ? short(name, NAME_LENGTH) : 'An author'} on ${SITE}`;
    }

    return title ? short(title, TITLE_LENGTH) : `${name ? short(name, NAME_LENGTH) : 'A post'} on ${SITE}`;
}
