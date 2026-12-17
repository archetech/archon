import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import Markdown, { Embeds, MATH_LIMIT, MathText, settleDollars } from '../Markdown';
import type { Embedding } from '../Markdown';

// Math as Memeplex says a client shows it: docs/plans/memeplex-reference-1436.md,
// "Text formatting". It is written between dollars, as in Pandoc, Jupyter and
// GitHub, and is LaTeX that a stranger wrote.

const shown = (text: string) => render(<Markdown text={text} />).container;
const math = (page: HTMLElement) => [...page.querySelectorAll('.katex')];
// What was written, which KaTeX keeps beside what it renders.
const latex = (element: Element) => element.querySelector('annotation')?.textContent?.trim();
const apart = (element: Element) => element.closest('.katex-display') !== null;

// The markup is made by the KaTeX that `rehype-katex` renders with, and laid
// out by the stylesheet of the KaTeX the pages depend on. They have to be one
// KaTeX: another's stylesheet names other classes, and math is then shown with
// its scripts full size and out of place and its roots empty.
describe('the KaTeX that renders math', () => {
    const modules = join(process.cwd(), 'node_modules');
    const version = (path: string) => JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).version as string;

    it('is the one whose stylesheet the pages carry', () => {
        const nested = join(modules, 'rehype-katex', 'node_modules', 'katex');
        const renders = existsSync(nested) ? version(nested) : version(join(modules, 'katex'));

        expect(renders).toBe(version(join(modules, 'katex')));
    });

    it('lays out by its own rules, which no rule of the pages reaches', () => {
        // KaTeX gives some of its elements class names the pages also use, such
        // as `text` on the span of a \text{…}. A rule of the pages for such a
        // class applies inside a formula unless it excludes KaTeX, and lets the
        // formula wrap and break inside words. So every rule naming a class
        // that KaTeX uses mentions KaTeX.
        const formulas = String.raw`$$
\frac{S_n}{m} \longrightarrow b \qquad\text{and}\qquad \boxed{V_b \text{ is transcendental}} \tag{3}
$$

$$
\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \begin{cases} a & b \\ c & d \end{cases} \sqrt[3]{x} \overline{x} \hat{x} \xrightarrow{a} \sum_{i}^{n} \int_0^1 \left( \frac{a}{b} \right) \textbf{t} \mathrm{r}
$$`;
        const page = shown(formulas);
        const classes = new Set([...page.querySelectorAll('.katex *')].flatMap(each => [...each.classList]));
        const styles = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const selectors = [...styles.matchAll(/([^{}]+)\{/g)].flatMap(([, list]) => list.split(',').map(each => each.trim()));

        expect(classes.has('text')).toBe(true);
        for (const selector of selectors) {
            for (const name of classes) {
                if (new RegExp(`\\.${name}(?![\\w-])`).test(selector)) {
                    expect(selector).toContain('katex');
                }
                // The exclusion adds no specificity, or it would outrank later
                // rules for the same element, such as Markdown's `white-space: normal`.
                if (/:not\(\s*\.katex/.test(selector)) {
                    expect(selector).toMatch(/:not\(:where\(\.katex/);
                }
            }
        }
    });

    it('lays out with classes that stylesheet has', () => {
        const page = shown(String.raw`$x_0^2 + \sqrt{y}$`.replace(String.fromCharCode(92, 92), String.fromCharCode(92)));
        const styles = readFileSync(join(modules, 'katex', 'dist', 'katex.min.css'), 'utf8');
        const sized = page.querySelector('.msupsub [class*="reset-size"]');

        expect(sized).not.toBeNull();
        // Each class that sizes a script is one the stylesheet styles.
        for (const name of [...sized!.classList].filter(each => each !== 'mtight')) {
            expect(styles).toContain('.' + name);
        }
    });

    // KaTeX limits only positive sizes, so a negative \kern, \hspace or \rule,
    // or a box moved inside \smash, \rlap or \llap, is drawn outside the boxes
    // it lays out, over other posts and the header. Each box is clipped, inline
    // math is no wider than its line, and math set apart scrolls, in a body as
    // in a title, subtitle or summary.
    it('is drawn only inside the boxes it lays out', () => {
        const rules = new Map([...readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .matchAll(/([^{}]+)\{([^{}]*)\}/g)]
            .flatMap(([, list, body]) => list.split(',').map(each => [each.trim(), body] as const)));
        const declared = (selector: string, property: string) =>
            new RegExp(`(^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(rules.get(selector) ?? '')?.[2].trim();

        expect(declared('.katex .katex-base', 'overflow')).toBe('clip');
        expect(declared('.katex .katex-base', 'max-width')).toBe('100%');
        expect(parseFloat(declared('.katex .katex-base', 'overflow-clip-margin') ?? '')).toBeLessThanOrEqual(0.5);
        expect(declared('.katex-display .katex-base', 'max-width')).toBe('none');
        expect(declared('.katex-display', 'overflow-x')).toBe('auto');
        expect(declared('.katex-display', 'overflow-y')).toBe('hidden');

        // Those are the boxes KaTeX draws every formula in: nothing it draws
        // is outside one, apart from an equation's tag, which is inside what
        // is set apart.
        const page = shown(String.raw`Inline $\kern{-50em}\colorbox{red}{x} + \frac{a}{b}$ and

$$\smash{\rule[-10em]{30em}{2em}} \tag{1}$$`);
        for (const html of page.querySelectorAll('.katex-html')) {
            for (const child of html.children) {
                expect(['katex-base', 'katex-tag', 'katex-newline'].some(name => child.classList.contains(name))).toBe(true);
            }
        }
        expect(page.querySelectorAll('.katex-base')).not.toHaveLength(0);
        expect(page.querySelector('.katex-tag')?.closest('.katex-display')).not.toBeNull();
    });
});

describe('math', () => {
    it('is rendered in a line between single dollars', () => {
        const page = shown(String.raw`Euler wrote $e^{i\pi} + 1 = 0$ and it held.`);

        expect(math(page).map(latex)).toStrictEqual([String.raw`e^{i\pi} + 1 = 0`]);
        expect(math(page).map(apart)).toStrictEqual([false]);
        expect(page.querySelector('p')?.textContent?.startsWith('Euler wrote ')).toBe(true);
        expect(page.querySelector('p')?.textContent?.endsWith(' and it held.')).toBe(true);
    });

    it('is set apart between double dollars, in a line or on lines of its own, and in a block marked math', () => {
        const page = shown([
            String.raw`In a line: $$\int_0^1 x\,dx$$`,
            '',
            '$$',
            'x^2',
            '$$',
            '',
            '```math',
            String.raw`\frac{a}{b}`,
            '```',
        ].join('\n'));

        expect(math(page).map(latex)).toStrictEqual([String.raw`\int_0^1 x\,dx`, 'x^2', String.raw`\frac{a}{b}`]);
        expect(math(page).map(apart)).toStrictEqual([true, true, true]);
    });

    it('keeps its own marks: an underscore and a star are the math\'s, and not Markdown\'s', () => {
        const page = shown('$a_1 * b_2 * c_3$');

        expect(math(page).map(latex)).toStrictEqual(['a_1 * b_2 * c_3']);
        expect(page.querySelector('em')).toBeNull();
    });

    it.each([
        ['two prices', 'it costs $5 and $10', 'it costs $5 and $10'],
        ['a space after the opening dollar', 'p $ x$ q', 'p $ x$ q'],
        ['a space before the closing dollar', 'p $x $ q', 'p $x $ q'],
        ['a digit after the closing dollar', 'from $5$6 a head', 'from $5$6 a head'],
        ['dollars that are escaped', String.raw`that is \$5 and \$6`, 'that is $5 and $6'],
        ['dollars in code', 'in `code $x$` here', 'in code $x$ here'],
    ])('leaves %s as the text it is', (_name, text, read) => {
        const page = shown(text);

        expect(math(page)).toHaveLength(0);
        expect(page.textContent).toBe(read);
    });

    it('reads what is between dollars that are not math as the Markdown it is', () => {
        const page = shown('a $ **bold** $ and $ [a link](https://example.org/) $ and $ <b>not bold</b> $ end');

        expect(math(page)).toHaveLength(0);
        expect(page.querySelector('strong')?.textContent).toBe('bold');
        expect(page.querySelector('a')?.getAttribute('href')).toBe('https://example.org/');
        // And under the same rules as any text: HTML is shown as the text it is.
        expect(page.querySelector('b')).toBeNull();
        expect(page.textContent).toBe('a $ bold $ and $ a link $ and $ <b>not bold</b> $ end');
    });

    it('renders math that comes after a dollar that is not math', () => {
        const page = shown('It costs $5, and $x^2$ is math, as is $y$; so $6 is not.');

        expect(math(page).map(latex)).toStrictEqual(['x^2', 'y']);
        expect(page.textContent?.startsWith('It costs $5, and ')).toBe(true);
        expect(page.textContent?.endsWith('; so $6 is not.')).toBe(true);
    });

    it('does so inside emphasis, a list and a heading', () => {
        const page = shown('**costs $5 and $a$**\n\n- costs $5 and $b$\n\n# Costs $5 and $c$');

        expect(math(page).map(latex)).toStrictEqual(['a', 'b', 'c']);
        expect(page.querySelector('strong')?.textContent?.startsWith('costs $5 and ')).toBe(true);
        expect(page.querySelectorAll('li')).toHaveLength(1);
        expect(page.querySelector('h1')?.textContent?.startsWith('Costs $5 and ')).toBe(true);
    });

    it('still names a link and an image by an address given elsewhere in the text', () => {
        const page = shown([
            'Costs $5 and $x$, see [the site][ref] and ![a chart][pic].',
            '',
            '[ref]: https://example.org/',
            '[pic]: https://example.org/chart.png',
        ].join('\n'));

        expect(math(page).map(latex)).toStrictEqual(['x']);
        expect([...page.querySelectorAll('a')].map(each => [each.textContent, each.getAttribute('href')])).toStrictEqual([
            ['the site', 'https://example.org/'],
            // An image elsewhere is a link the reader may follow, and is not loaded.
            ['a chart', 'https://example.org/chart.png'],
        ]);
        expect(page.querySelector('img')).toBeNull();
        // The addresses are given once, and are no part of what is shown.
        expect(page.textContent).not.toContain('[ref]');
        expect(page.textContent?.startsWith('Costs $5 and ')).toBe(true);
    });

    it('still shows an embed whose address is given elsewhere, after a dollar that is not math', async () => {
        const asked: string[] = [];
        const embedding: Embedding = {
            object: async (did, version) => { asked.push(`${did} ${version}`); return { text: 'Quoted.' }; },
            image: () => '',
            card: object => <blockquote>{String((object as { text: string }).text)}</blockquote>,
        };

        render(
            <Embeds.Provider value={embedding}>
                <Markdown text={'Costs $5, and see:\n\n![a post][quoted]\n\nIt costs $6 too: ![again][quoted]\n\n[quoted]: did:cid:bagaaieraquoted?versionId=bafyv1'} />
            </Embeds.Provider>,
        );

        await waitFor(() => expect(screen.getAllByText('Quoted.')).toHaveLength(2));
        expect(asked).toStrictEqual(['did:cid:bagaaieraquoted bafyv1', 'did:cid:bagaaieraquoted bafyv1']);
    });

    it('leaves the Markdown around a dollar that is not math as it is', () => {
        const page = shown('**costs $5** and $x$\n\n> Costs $5 and $y$\n> today\n\n| price | math |\n|---|---|\n| $5 | $z$ |');

        expect(math(page).map(latex)).toStrictEqual(['x', 'y', 'z']);
        expect(page.querySelector('strong')?.textContent).toBe('costs $5');
        expect(page.querySelector('blockquote')?.textContent).toContain('Costs $5 and ');
        expect(page.querySelector('blockquote')?.textContent).toContain('today');
        expect(page.querySelectorAll('blockquote p')).toHaveLength(1);
        expect(screen.getAllByRole('cell')[0].textContent).toBe('$5');
    });

    it('takes a dollar for math only with the very next one, and never across a line left empty', () => {
        // The first dollar would close on the third, were math to hold a dollar of its own.
        expect(math(shown('$a and $b$')).map(latex)).toStrictEqual(['b']);
        expect(math(shown('$a\n\nb$'))).toHaveLength(0);
        expect(math(shown('$a\nb$')).map(latex)).toStrictEqual(['a\nb']);
        // One dollar does not close two.
        expect(math(shown('$$a$ and $b$$'))).toHaveLength(0);
    });

    it('takes a backslash to be before one dollar, and the next as free to open math', () => {
        const page = shown(String.raw`\$$x$ and \\$y$ and \$\$z`);

        expect(math(page).map(latex)).toStrictEqual(['x', 'y']);
        // A dollar, the math, a backslash that was itself escaped, the math, and two dollars.
        expect(page.textContent?.startsWith('$')).toBe(true);
        expect(page.textContent).toContain(' and \\');
        expect(page.textContent?.endsWith(' and $$z')).toBe(true);
    });

    it('settles the dollars of a long text of many code spans without going through them for each', () => {
        // As long as a body may be, and all code spans and prices.
        const text = Array.from({ length: 20_000 }, (_, index) => '`c$' + index + '` $5').join(' ');
        const settled = settleDollars(text);

        // Every dollar outside code is given a backslash, and none inside.
        expect(settled.length).toBe(text.length + 20_000);
        expect(settled.startsWith('`c$0` ' + String.fromCharCode(92) + '$5 `c$1` ')).toBe(true);
    });

    it('leaves a dollar alone in a bare address, in HTML and in code, where a backslash would be shown', () => {
        const page = shown('See https://example.org/?a=$1&b=$2 and <b title="$3">$4</b> and `$5` and\n\n    $6 indented');

        expect(math(page)).toHaveLength(0);
        expect(page.querySelector('a')?.getAttribute('href')).toBe('https://example.org/?a=$1&b=$2');
        expect(page.textContent).not.toContain(String.fromCharCode(92));
        expect(page.textContent).toContain('<b title="$3">$4</b>');
        expect(page.querySelector('pre code')?.textContent).toContain('$6 indented');
    });

    it('shows a text of nothing but dollars as it was written', () => {
        const text = Array.from({ length: 200 }, (_, index) => `$ ${index} $`).join(' ');
        const page = shown(text);

        expect(math(page)).toHaveLength(0);
        expect(page.textContent).toBe(text);
    });

    it('runs no command that reaches outside the math', () => {
        const page = shown([
            String.raw`$\href{javascript:alert(1)}{x}$`,
            String.raw`$\url{https://tracker.example/}$`,
            String.raw`$\includegraphics{https://tracker.example/x.png}$`,
            String.raw`$\htmlClass{top}{x}$`,
            String.raw`$\htmlData{a=b}{x}$`,
            String.raw`$\htmlStyle{position:fixed}{x}$`,
        ].join(' '));

        expect(page.querySelector('a')).toBeNull();
        expect(page.querySelector('img')).toBeNull();
        expect(page.querySelectorAll('[href], [src], [data-a]')).toHaveLength(0);
        expect(page.querySelector('.top')).toBeNull();
        expect([...page.querySelectorAll('[style]')].some(each => /position/.test(each.getAttribute('style') ?? ''))).toBe(false);
    });

    it('shows math that cannot be rendered as it was written, and makes no element of HTML in it', () => {
        const page = shown([String.raw`$\frac{a}{$`, String.raw`$\notacommand{x}$`, '$<img src=x onerror=alert(1)>$'].join(' and '));

        expect(page.querySelector('img')).toBeNull();
        expect(page.textContent).toContain(String.raw`\frac{a}{`);
        expect(page.textContent).toContain(String.raw`\notacommand`);
        expect(page.textContent).toContain('<img src=x onerror=alert(1)>');
    });

    it('does not let a macro grow without end', () => {
        const page = shown(String.raw`$\def\x{\x\x}\x$`);

        // KaTeX refuses it, and it is shown as written.
        expect(page.querySelector('.katex-html')).toBeNull();
        expect(page.textContent).toContain(String.raw`\def\x{\x\x}\x`);
    });

    it('renders no more than so much, and shows the rest as written', () => {
        const long = 'x'.repeat(MATH_LIMIT + 1);
        const page = shown(`$${long}$\n\n$$\n${long.replace(/x/g, 'y')}\n$$\n\n\`\`\`math\n${long.replace(/x/g, 'z')}\n\`\`\``);

        expect(math(page)).toHaveLength(0);
        expect(page.textContent).toContain(long);
        expect([...page.querySelectorAll('pre code')].map(each => each.textContent?.trim().charAt(0))).toStrictEqual(['y', 'z']);
    });

    it('is rendered beside the rest of Markdown, and inside what a card shows', () => {
        const page = render(<Markdown text={'A **bold** claim: $x < y$.\n\n- one $a$\n- two'} embeds={false} />).container;

        expect(math(page).map(latex)).toStrictEqual(['x < y', 'a']);
        expect(page.querySelector('strong')?.textContent).toBe('bold');
        expect(page.querySelectorAll('li')).toHaveLength(2);
    });
});

// A summary or a subtitle is plain text, but its math is math by the same rule
// as in a text, and is rendered by the same KaTeX.
describe('math in a summary', () => {
    const summary = (text: string) => render(<MathText className="text summary" text={text} />).container;

    it('is rendered in a line between single dollars, and set apart between double dollars', () => {
        const page = summary(String.raw`So $\mu(V_b) = b$ for every base $b \geq 2$, and $$\sum_n 10^{-n!}$$ is one.`);

        expect(math(page).map(latex)).toStrictEqual([String.raw`\mu(V_b) = b`, String.raw`b \geq 2`, String.raw`\sum_n 10^{-n!}`]);
        expect(math(page).map(apart)).toStrictEqual([false, false, true]);
    });

    it('follows the rule for which dollars are math', () => {
        const text = 'It cost $5 and then $6.';

        expect(math(summary(text))).toHaveLength(0);
        expect(summary(text).textContent).toBe(text);
        expect(math(summary('Code `$x$` is no math here, but $y$ is.')).map(latex)).toStrictEqual(['y']);
    });

    it('shows math too long to render as it was written', () => {
        const long = `$${'x'.repeat(MATH_LIMIT + 1)}$`;

        expect(math(summary(long))).toHaveLength(0);
        expect(summary(long).textContent).toBe(long);
    });
});
