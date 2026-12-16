import config from './config.js';
import Hyperswarm from 'hyperswarm';
import goodbye from 'graceful-goodbye';
import { join } from 'path';

import GatekeeperClient from '@didcid/clients/gatekeeper';
import KeymasterClient from '@didcid/clients/keymaster';
import KuboClient from '@didcid/ipfs/kubo';
import CipherNode from '@didcid/cipher/node';
import { installProcessGuards } from '@didcid/common/process-guards';
import { fileStore } from './self-merge.js';
import { configure, main } from './hyperswarm-mediator.js';

configure({
    gatekeeper: new GatekeeperClient(),
    keymaster: new KeymasterClient(),
    ipfs: new KuboClient(),
    cipher: new CipherNode(),
    selfMergeStore: fileStore(join(config.dataDir, 'self-merge.json')),
    createHyperswarm: keyPair => new Hyperswarm({ keyPair, maxPeers: config.maxPeers }),
    goodbye,
});

// Fatal until main resolves, then log-and-continue: the mediator binds its
// metrics port partway through startup, so a failure after that would
// otherwise leave a process serving metrics and mediating nothing.
const startupComplete = installProcessGuards('Hyperswarm mediator');

process.stdin.on('data', d => {
    if (d.toString().startsWith('q')) {
        process.exit();
    }
});

main().then(startupComplete);
