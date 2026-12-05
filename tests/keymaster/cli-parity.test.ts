import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// AGENTS.md requires the three CLIs to stay in parity:
//
//   packages/keymaster/src/cli.ts        (library-backed)
//   python/keymaster/src/keymaster/cli.py (library-backed, pure-Python port)
//   scripts/archon-cli.js                (service-backed; this is the `archon` command)
//
// That rule used to be enforced by memory alone, and scripts/archon-cli.js had
// drifted 40 commands behind before anyone noticed. These tests enforce it
// instead.

// Commands that are deliberately not mirrored, with the reason. Anything else
// appearing on one CLI and not the others is a failure, not an exception.
const SCRIPT_ONLY = new Set([
    // Times round trips through the Keymaster *service*. The other two CLIs use
    // the library directly and so have no service round trip to measure.
    'perf-test',
]);

// Resolve from this file, not process.cwd(). cwd is process-global and the unit
// suite runs --runInBand, so any test that chdirs -- and fails or times out
// before restoring -- would otherwise make this suite fail with an ENOENT that
// names an unrelated temp directory.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readSource(relativePath: string): string {
    return readFileSync(path.join(REPO_ROOT, relativePath), 'utf-8');
}

const packageCli = readSource('packages/keymaster/src/cli.ts');
const scriptCli = readSource('scripts/archon-cli.js');
const pythonCli = readSource('python/keymaster/src/keymaster/cli.py');

// commander: .command('name <required> [optional]')
function commanderSignatures(source: string): Map<string, string> {
    const signatures = new Map<string, string>();
    for (const match of source.matchAll(/\.command\('([^']+)'/g)) {
        const [name, ...args] = match[1].split(' ');
        signatures.set(name, args.join(' '));
    }
    return signatures;
}

// argparse: add("name", "description", handler)
function pythonCommands(source: string): string[] {
    return [...source.matchAll(/\badd\("([a-z0-9-]+)"/g)].map(match => match[1]).sort();
}

function commandNames(source: string): string[] {
    return [...commanderSignatures(source).keys()].sort();
}

// Argument shape, not argument names: '<did> <registry>' and '<id> <registry>'
// describe the same interface, and one CLI calling it `did` where another calls
// it `id` is cosmetic. A differing count, or required where the other is
// optional, is not.
function argumentShape(args: string): string {
    return args
        .split(' ')
        .filter(Boolean)
        .map(arg => (arg.startsWith('<') ? '<>' : arg.startsWith('[') ? '[]' : arg))
        .join(' ');
}

// The source of one commander command: from its .command( to the next.
function commandBlock(source: string, command: string): string {
    const start = source.indexOf(`.command('${command}`);
    if (start === -1) {
        return '';
    }
    const next = source.indexOf('.command(', start + 1);
    return source.slice(start, next === -1 ? undefined : next);
}

function optionsFor(source: string, command: string): string[] {
    const block = commandBlock(source, command);
    return [...block.matchAll(/\.option\('([^']+)'/g)]
        .map(match => match[1].split(',').map(part => part.trim()).pop() as string)
        .sort();
}

describe('CLI parity across entry points', () => {
    const expected = commandNames(packageCli).filter(name => !SCRIPT_ONLY.has(name));

    it('has commands to compare', () => {
        expect(expected.length).toBeGreaterThan(100);
    });

    it('exposes the same commands in the script CLI as the package CLI', () => {
        expect(commandNames(scriptCli).filter(name => !SCRIPT_ONLY.has(name))).toEqual(expected);
    });

    it('exposes the same commands in the Python CLI as the package CLI', () => {
        expect(pythonCommands(pythonCli).filter(name => !SCRIPT_ONLY.has(name))).toEqual(expected);
    });

    it('declares the same options on each command in both JS CLIs', () => {
        const mismatches: string[] = [];

        for (const command of expected) {
            const fromPackage = optionsFor(packageCli, command);
            const fromScript = optionsFor(scriptCli, command);

            if (JSON.stringify(fromPackage) !== JSON.stringify(fromScript)) {
                mismatches.push(`${command}: package ${JSON.stringify(fromPackage)} vs script ${JSON.stringify(fromScript)}`);
            }
        }

        expect(mismatches).toEqual([]);
    });

    it('takes the same argument shape on each command in both JS CLIs', () => {
        const fromPackage = commanderSignatures(packageCli);
        const fromScript = commanderSignatures(scriptCli);
        const mismatches: string[] = [];

        for (const command of expected) {
            const packageShape = argumentShape(fromPackage.get(command) ?? '');
            const scriptShape = argumentShape(fromScript.get(command) ?? '');

            if (packageShape !== scriptShape) {
                mismatches.push(`${command}: package '${packageShape}' vs script '${scriptShape}'`);
            }
        }

        expect(mismatches).toEqual([]);
    });

    // The options one command declares in the Python CLI, from its add( to the next.
    const pythonOptions = (command: string) => {
        const start = pythonCli.indexOf(`add("${command}"`);
        const next = /\n {4}(?:sp = )?add\(/.exec(pythonCli.slice(start + 1));
        const block = pythonCli.slice(start, next ? start + 1 + next.index : undefined);
        return [...block.matchAll(/add_argument\((?:"-\w", )?"(--[a-z-]+)"/g)].map(match => match[1]).sort();
    };
    const withoutTypes = (block: string) => block.replace(/error: any/g, 'error').replace(/\n\s*\n/g, '\n').trimEnd();

    it('gives the Cashu commands the same options in the Python CLI', () => {
        const commands = expected.filter(command => command.includes('cashu'));

        expect(commands).toHaveLength(21);
        for (const command of commands) {
            const options = optionsFor(packageCli, command).map(option => option.split(' ')[0]);
            expect({ command, options: pythonOptions(command) }).toEqual({ command, options });
        }
    });

    it('runs the same Cashu handlers in both JS CLIs', () => {
        for (const command of expected.filter(name => name.includes('cashu'))) {
            expect(withoutTypes(commandBlock(packageCli, command))).toBe(withoutTypes(commandBlock(scriptCli, command)));
        }
    });

    const grantCommands = ['create-grant', 'list-grants', 'update-grant', 'revoke-grant', 'publish-site', 'unpublish-site'];

    it('gives the grant commands the same options in the Python CLI', () => {
        for (const command of grantCommands) {
            const options = optionsFor(packageCli, command).map(option => option.split(' ')[0]);
            expect({ command, options: pythonOptions(command) }).toEqual({ command, options });
        }
        expect(pythonOptions('create-grant')).toEqual(['--actions', '--alias', '--expires', '--no-expiry', '--registry']);
        expect(pythonOptions('update-grant')).toEqual(['--actions', '--all-actions', '--expires', '--no-expiry']);
    });

    it('runs the same grant handlers in both JS CLIs', () => {
        // A command's own source, without what introduces the command after it.
        const handler = (source: string, command: string) => {
            const block = commandBlock(source, command);
            return withoutTypes(block.slice(0, block.lastIndexOf('\n    });')));
        };

        for (const command of grantCommands) {
            expect(expected).toContain(command);
            expect(handler(packageCli, command)).toBe(handler(scriptCli, command));
            expect(handler(packageCli, command)).toContain('keymaster.');
        }
    });

    const memeplexCommands = ['memeplex-request-grant', 'memeplex-publish', 'memeplex-edit', 'memeplex-withdraw', 'memeplex-hand-over', 'memeplex-continue', 'memeplex-status'];

    it('runs the same Memeplex handlers in both JS CLIs', () => {
        const handler = (source: string, command: string) => {
            const block = commandBlock(source, command);
            return withoutTypes(block.slice(0, block.lastIndexOf('\n    });')));
        };

        expect(expected.filter(command => command.startsWith('memeplex-'))).toStrictEqual([...memeplexCommands].sort());
        for (const command of memeplexCommands) {
            expect(handler(packageCli, command)).toBe(handler(scriptCli, command));
            expect(handler(packageCli, command)).toContain('keymaster.memeplex');
        }
    });

    it('does not let a script-only command quietly become a general exception', () => {
        // If a SCRIPT_ONLY command ever does appear in the other CLIs, the
        // exception is stale and should be deleted rather than left to hide drift.
        for (const command of SCRIPT_ONLY) {
            expect(commandNames(packageCli)).not.toContain(command);
            expect(pythonCommands(pythonCli)).not.toContain(command);
            expect(commandNames(scriptCli)).toContain(command);
        }
    });

    // The rule covered commands and options only, so the three could differ in
    // how they are configured without anything noticing. The Python CLI read
    // nothing but os.environ while the other two loaded a .env, which made any
    // documentation recommending one false for Python users (#1016).
    it('all read a .env from the working directory', () => {
        expect(packageCli).toMatch(/dotenv\.config\(\)/);
        expect(scriptCli).toMatch(/dotenv\.config\(\)/);
        // Matching `load_dotenv(` alone is satisfied by the definition of the
        // wrapper, so this requires main to actually call it.
        expect(pythonCli).toMatch(/def main\([^)]*\)[^:]*:\n\s+_load_dotenv\(\)/);
    });

    it('does not let the Python CLI search parent directories for one', () => {
        // load_dotenv() with no argument resolves from the installed package's
        // location rather than the caller's, so it would not find the user's
        // .env at all. The other two read the working directory only.
        expect(pythonCli).toMatch(/load_dotenv\(Path\.cwd\(\) \/ "\.env", override=False\)/);
    });
});

// Which commands may run before a wallet exists is policy, held as an allowlist
// in each CLI. The two lists have to agree, and each entry has to be honest:
// a command on the list either creates or replaces a wallet in its own handler,
// provisions explicitly, or never touches one. An entry that does none of those
// reaches loadWallet on an empty store and fails with 'Wallet not found' -- the
// regression #1050's review caught on the MCP surface.
describe('wallet-optional command policy', () => {
    const jsAllowlist = [...packageCli.matchAll(/walletOptionalCommands = \[([^\]]+)\]/g)]
        .flatMap(m => m[1].split(',').map(part => part.trim().replace(/^'|'$/g, '')))
        .filter(Boolean)
        .sort();
    const pyAllowlist = (() => {
        const start = pythonCli.indexOf('WALLET_OPTIONAL_COMMANDS = {');
        const end = pythonCli.indexOf('}', start);
        return [...pythonCli.slice(start, end).matchAll(/"([a-z-]+)"/g)].map(m => m[1]).sort();
    })();

    it('is declared in both CLIs', () => {
        expect(jsAllowlist.length).toBeGreaterThan(0);
        expect(pyAllowlist.length).toBeGreaterThan(0);
    });

    it('is the same list in both CLIs', () => {
        expect(pyAllowlist).toEqual(jsAllowlist);
    });

    // What each allowlisted handler does about the wallet, by name. A command
    // that creates, replaces or provisions has a positive pattern; a command
    // that needs no wallet is marked null and is checked for the absence of a
    // read instead -- the defect this guard exists to catch is a wallet read
    // creeping into a handler that runs before one exists.
    const HANDLES_ITS_OWN_WALLET: Record<string, RegExp | null> = {
        'create-wallet': /loadOrCreateWallet\(/,
        'new-wallet': /newWallet\(/,
        'create-id': /loadOrCreateWallet\(/,
        'import-wallet': /newWallet\(/,
        'restore-wallet-file': /saveWallet\(/,
        'list-registries': null,
        'check-did': null,
        'memeplex-status': null,
    };
    const READS_THE_WALLET = /\.(loadWallet|mutateWallet|decryptMnemonic)\(/;

    // argparse: handlers are `async def cmd_<name>` with hyphens as underscores;
    // the block runs to the next top-level def.
    function pythonCommandBlock(source: string, command: string): string {
        const name = `cmd_${command.replace(/-/g, '_')}`;
        const start = source.indexOf(`async def ${name}(`);
        if (start === -1) {
            return '';
        }
        const next = source.slice(start + 1).search(/\n(?:async )?def /);
        return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
    }

    const PY_HANDLES_ITS_OWN_WALLET: Record<string, RegExp | null> = {
        'create-wallet': /load_or_create_wallet\(/,
        'new-wallet': /new_wallet\(/,
        'create-id': /load_or_create_wallet\(/,
        'import-wallet': /new_wallet\(/,
        'restore-wallet-file': /save_wallet\(/,
        'list-registries': null,
        'check-did': null,
        'memeplex-status': null,
    };
    const PY_READS_THE_WALLET = /\.(load_wallet|decrypt_mnemonic)\(/;

    it.each(pyAllowlist)('%s handles the wallet itself in the Python CLI', (command) => {
        expect(PY_HANDLES_ITS_OWN_WALLET).toHaveProperty(command);
        const pattern = PY_HANDLES_ITS_OWN_WALLET[command];
        const handler = pythonCommandBlock(pythonCli, command);
        expect(handler).not.toBe('');

        if (pattern === null) {
            expect(handler).not.toMatch(PY_READS_THE_WALLET);
        } else {
            expect(handler).toMatch(pattern);
        }
    });

    it.each(jsAllowlist)('%s handles the wallet itself in the package CLI', (command) => {
        expect(HANDLES_ITS_OWN_WALLET).toHaveProperty(command);
        const pattern = HANDLES_ITS_OWN_WALLET[command];
        const handler = commandBlock(packageCli, command);

        if (pattern === null) {
            expect(handler).not.toMatch(READS_THE_WALLET);
        } else {
            expect(handler).toMatch(pattern);
        }
    });
});

// Both CLIs are meant to open one wallet on one machine, which holds only while
// they agree on where a wallet lives and what it is called. Each suite pins
// those rules as its own literals -- the SQLite candidate list is asserted
// separately in wallet-location.test.ts and test_wallet_location.py -- so a
// change made on one side and updated in its own test leaves the other silently
// resolving somewhere else, with both suites green (#1075).
describe('wallet location rules', () => {
    const walletLocation = readSource('packages/keymaster/src/wallet-location.ts');

    // A scanner, not a pattern: both files name the same paths in prose, and
    // `./wallet.json` inside a comment is not a rule. Telling the two apart
    // means tracking comments, docstrings and string state, which is what a
    // pattern over the raw text cannot do.
    function stringLiterals(source: string): string[] {
        const found: string[] = [];
        let index = 0;

        while (index < source.length) {
            const rest = source.slice(index);

            if (rest.startsWith('//') || rest.startsWith('#')) {
                const end = source.indexOf('\n', index);
                index = end === -1 ? source.length : end;
                continue;
            }

            if (rest.startsWith('/*')) {
                const end = source.indexOf('*/', index + 2);
                index = end === -1 ? source.length : end + 2;
                continue;
            }

            // Docstrings carry the same prose as comments, and are not rules.
            const triple = ['"""', "'''"].find(quote => rest.startsWith(quote));
            if (triple) {
                const end = source.indexOf(triple, index + 3);
                index = end === -1 ? source.length : end + 3;
                continue;
            }

            const quote = ['"', "'", '`'].find(mark => rest.startsWith(mark));
            if (quote) {
                let cursor = index + 1;
                let value = '';

                while (cursor < source.length && source[cursor] !== quote) {
                    if (source[cursor] === '\\') {
                        value += source[cursor + 1] ?? '';
                        cursor += 2;
                        continue;
                    }
                    value += source[cursor];
                    cursor += 1;
                }

                found.push(value);
                index = cursor + 1;
                continue;
            }

            index += 1;
        }

        return found;
    }

    // `${walletPath}` and `{wallet_path}` say the same thing about the same
    // value; the name each language gives it is not the rule.
    function rules(body: string): string[] {
        return stringLiterals(body)
            .map(literal => literal.replace(/\$\{[^}]*\}/g, '{}').replace(/\{[^}]*\}/g, '{}'))
            .sort();
    }

    function typescriptBody(name: string): string {
        const start = walletLocation.indexOf(`export function ${name}(`);
        const end = walletLocation.indexOf('\n}', start);

        return start === -1 ? '' : walletLocation.slice(start, end);
    }

    function pythonBody(name: string): string {
        const start = pythonCli.indexOf(`def ${name}(`);
        const end = pythonCli.indexOf('\ndef ', start + 1);

        return start === -1 ? '' : pythonCli.slice(start, end === -1 ? undefined : end);
    }

    // Where a wallet is, what it is called, and what the CLI says when it is
    // not there. Functions whose rule is not written as a literal on both sides
    // are left out: resolveWalletPath reads ARCHON_WALLET_PATH as a property in
    // TypeScript and as a string in Python, so comparing them compares syntax.
    const PAIRS = [
        ['defaultWalletFile', 'default_wallet_file'],
        ['directoryWallets', 'directory_wallets'],
        ['legacyWalletPath', 'legacy_wallet_path'],
        ['walletBackend', 'wallet_backend'],
        ['walletNotFoundMessage', 'wallet_not_found_message'],
        ['strandedWalletMessage', 'stranded_wallet_message'],
    ] as const;

    it('finds the rules it means to compare', () => {
        for (const [typescript, python] of PAIRS) {
            expect(typescriptBody(typescript)).not.toBe('');
            expect(pythonBody(python)).not.toBe('');
        }

        expect(rules(typescriptBody('directoryWallets'))).toContain('./wallet.db');
        expect(rules(typescriptBody('walletNotFoundMessage')).length).toBeGreaterThanOrEqual(4);
    });

    it.each(PAIRS)('%s and %s state the same rule', (typescript, python) => {
        expect(rules(pythonBody(python))).toStrictEqual(rules(typescriptBody(typescript)));
    });

    it('keeps the wallet in the same home directory', () => {
        const home = /ARCHON_HOME_DIRECTORY\s*=\s*["'](.+?)["']/;

        expect(pythonCli.match(home)?.[1]).toBe(walletLocation.match(home)?.[1]);
    });
});
