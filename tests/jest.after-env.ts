import { createRequire } from 'node:module';
import { PerformanceObserver } from 'node:perf_hooks';

// Every test file in a run shares Node's built-in modules. An object that a
// file leaves registered with one of them keeps that file's whole module graph
// alive until the run ends. This file releases the two kinds that tests leave
// behind once each file has finished.

// Jest skips afterAll in a file whose tests are all skipped, but still runs
// this setup file for it. The release function is therefore also kept on a
// shared object, and the next file's setup calls it if it is still there.
const RELEASE = Symbol.for('archon.tests.releaseSharedState');
const holder = PerformanceObserver as unknown as { [RELEASE]?: () => void };
holder[RELEASE]?.();

// prom-client's default metrics connect a PerformanceObserver for garbage
// collection events each time a mediator module is loaded.
const observe = PerformanceObserver.prototype.observe;
const observers = new Set<PerformanceObserver>();

PerformanceObserver.prototype.observe = function (this: PerformanceObserver, ...args: Parameters<PerformanceObserver['observe']>) {
    observers.add(this);
    return observe.apply(this, args);
};

// nock's interceptor creates its own HTTP parsers and frees them without
// closing them, so each one stays referenced by a native handle, along with the
// array and callbacks it was given in this file. Node closes every parser that
// it does not keep in its pool. Parsers that Node took from its pool are left
// alone, because Node returns them to the pool when their socket closes.
interface Parser {
    initialize(...args: unknown[]): void;
    close(): void;
}

const { HTTPParser, parsers } = createRequire(import.meta.url)('_http_common') as {
    HTTPParser: { prototype: Parser };
    parsers: { alloc(): Parser };
};
const initialize = HTTPParser.prototype.initialize;
const httpParsers = new Set<Parser>();
const pooled = new WeakSet<Parser>();

parsers.alloc = function (this: unknown) {
    const parser = Object.getPrototypeOf(parsers).alloc.call(this) as Parser;
    pooled.add(parser);
    return parser;
};

HTTPParser.prototype.initialize = function (this: Parser, ...args: unknown[]) {
    httpParsers.add(this);
    return initialize.apply(this, args);
};

function release() {
    delete holder[RELEASE];
    PerformanceObserver.prototype.observe = observe;
    for (const observer of observers) {
        observer.disconnect();
    }
    observers.clear();

    HTTPParser.prototype.initialize = initialize;
    delete (parsers as Partial<typeof parsers>).alloc;
    for (const parser of httpParsers) {
        if (!pooled.has(parser)) {
            parser.close();
        }
    }
    httpParsers.clear();
}

holder[RELEASE] = release;
afterAll(release);
