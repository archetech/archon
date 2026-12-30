import type Keymaster from '@didcid/keymaster';

// What an example of the book is given when it runs. An example is a module
// whose default export is an async function that takes this object.
export interface Book {
    // A Keymaster with a new, empty wallet, connected to a node.
    keymaster: Keymaster;
    // Another Keymaster with a new, empty wallet, connected to the same node:
    // a second user, or a second device of the same user.
    newKeymaster(): Promise<Keymaster>;
    // Prints what the example shows. Strings are printed as they are, and
    // anything else as indented JSON.
    log(...values: unknown[]): void;
    // The node's services, for an example that runs against a running node
    // rather than in its own process.
    stack?: Stack;
}

export interface Stack {
    // The node's Drawbridge, which serves its public routes and Herald's at
    // /names.
    drawbridge: string;
    // The node's admin key, for the operator's own requests.
    adminKey: string;
}
