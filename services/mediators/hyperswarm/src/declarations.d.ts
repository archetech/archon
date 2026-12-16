declare module 'graceful-goodbye' {
    export default function goodbye(handler: () => void): void;
}

declare module 'hyperswarm' {
    export interface HyperswarmConnection {
        remotePublicKey: Buffer;
        // False when the connection's buffer is past its high-water mark. The data
        // is still queued; 'drain' follows once the buffer has been handed on.
        write(data: string | Buffer): boolean;
        once(event: string, callback: (...args: any[]) => void): void;
        on(event: string, callback: (...args: any[]) => void): void;
        off(event: string, callback: (...args: any[]) => void): void;
        end?(): void;
        destroy(): void;
        readonly destroyed: boolean;
    }

    interface Discovery {
        flushed(): Promise<void>;
    }

    export interface HyperswarmKeyPair {
        publicKey: Buffer;
        secretKey?: Buffer;
    }

    export interface HyperswarmOptions {
        keyPair?: HyperswarmKeyPair;
        // The swarm opens no connection once it holds this many. It still
        // accepts them.
        maxPeers?: number;
    }

    export default class Hyperswarm {
        public keyPair: HyperswarmKeyPair;

        constructor(opts?: HyperswarmOptions);

        join(topic: Buffer, opts: { client: boolean; server: boolean }): Discovery;
        on(event: 'connection', listener: (conn: HyperswarmConnection) => void): void;
        destroy(): Promise<void>;
    }
}
