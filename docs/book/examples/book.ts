import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';

// What an example of the book is given when it runs. An example is a module
// whose default export is an async function that takes this object.
export interface Book {
    // A Keymaster with a new, empty wallet, connected to a node.
    keymaster: Keymaster;
    // Another Keymaster with a new, empty wallet, connected to the same node:
    // a second user, or a second device of the same user.
    newKeymaster(): Promise<Keymaster>;
    // The node the Keymasters above are connected to. An app builds its own
    // Keymaster on a client of its node: `GatekeeperClient.create({ url })`
    // from `@didcid/clients/gatekeeper`, or, for a node's Drawbridge, which
    // also serves the node's DIDComm relay, Cashu mint and Lightning wallets,
    // `DrawbridgeClient.create({ url })` from `@didcid/clients/drawbridge`.
    // An example that runs against the stack is given a Drawbridge client.
    gatekeeper: GatekeeperInterface;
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
    // An app registered with Herald's OpenID Connect provider by the node's
    // operator, as the app is given it: its client ID, its secret and the
    // redirect address it registered.
    heraldClient: HeraldClient;
}

export interface HeraldClient {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
}
