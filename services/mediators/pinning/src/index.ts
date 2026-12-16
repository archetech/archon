import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
// Before the mediator module, so that dotenv has loaded .env when that module
// reads the environment (GIT_COMMIT).
import config from './config.js';
import { createProvider } from './provider.js';
import { JsonPinStore } from './state.js';
import { configure, main } from './pinning-mediator.js';

configure({
    config,
    gatekeeper: new GatekeeperClient(),
    cipher: new CipherNode(),
    store: new JsonPinStore(config.statePath),
    provider: createProvider(),
});

main().catch(error => {
    console.error('Pinning mediator failed:', error);
    process.exit(1);
});
