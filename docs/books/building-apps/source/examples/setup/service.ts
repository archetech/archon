import KeymasterClient from '@didcid/clients/keymaster';
import type { Book } from '../../../../lib/book.js';

// The same through a Keymaster service. The service holds the wallet; the app
// calls it with the service's admin key, which it reads from its
// configuration. Only the app reaches the service: it is not on the public
// internet, and its port is bound to localhost unless the operator says
// otherwise.
export default async function service({ log }: Book) {
    const url = process.env.ARCHON_KEYMASTER_URL;
    const apiKey = process.env.ARCHON_ADMIN_API_KEY;
    if (!url || !apiKey) {
        throw new Error('ARCHON_KEYMASTER_URL and ARCHON_ADMIN_API_KEY must be set');
    }

    const keymaster = await KeymasterClient.create({ url, apiKey, waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });
    log('Registries:', await keymaster.listRegistries());

    // The service has one wallet and one current identity, which every caller
    // shares: creating an identity makes it current for all of them. Putting
    // the old one back afterwards is not atomic: another caller can act in
    // between. So this runs only on a service nothing else is using at the
    // time, such as one of the app's own while it is set up.
    const before = await keymaster.getCurrentId();
    const did = await keymaster.createId('Example app');
    log('Created', did);
    log('Listed:', (await keymaster.listIds()).includes('Example app'));
    log('Current identity:', await keymaster.getCurrentId());

    if (before) {
        await keymaster.setCurrentId(before);
    }
    await keymaster.removeId('Example app');
    log('Current identity put back:', await keymaster.getCurrentId() === before);
}
