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
}
