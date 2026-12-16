import BtcClient from 'bitcoin-core';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import KeymasterClient from '@didcid/clients/keymaster';
import JsonFile from './db/jsonfile.js';
import JsonRedis from './db/redis.js';
import JsonMongo from './db/mongo.js';
import JsonSQLite from './db/sqlite.js';
// Before the mediator module, so that dotenv has loaded .env when that module
// reads the environment (GIT_COMMIT).
import config from './config.js';
import axios from 'axios';
import { MediatorDbInterface } from './types.js';
import { configure, main } from './satoshi-mediator.js';

// Opens the configured database. A database other than the JSON file starts
// from the JSON file's contents when it is empty.
async function openPersister(): Promise<MediatorDbInterface> {
    let jsonPersister: MediatorDbInterface;

    const jsonFile = new JsonFile(config.dbName);

    if (config.db === 'redis') {
        jsonPersister = await JsonRedis.create(config.dbName);
    }
    else if (config.db === 'mongodb') {
        jsonPersister = await JsonMongo.create(config.dbName);
    }
    else if (config.db === 'sqlite') {
        jsonPersister = await JsonSQLite.create(config.dbName);
    }
    else {
        jsonPersister = jsonFile;
    }

    if (config.db !== 'json') {
        const jsonDb = await jsonPersister.loadDb();
        const fileDb = await jsonFile.loadDb();

        if (!jsonDb && fileDb) {
            await jsonPersister.saveDb(fileDb);
            console.log(`Database upgraded to ${config.db}`);
        }
        else {
            console.log(`Persisting to ${config.db}`);
        }
    }

    return jsonPersister;
}

configure({
    config,
    cipher: new CipherNode(),
    gatekeeper: new GatekeeperClient(),
    keymaster: new KeymasterClient(),
    btcClient: new BtcClient({
        host: config.rpcUrl || `http://${config.host}:${config.port}`,
        ...(config.rpcUrl ? {} : {
            username: config.user,
            password: config.pass,
        }),
    }),
    fallbackBtcClient: config.fallbackRpcUrl
        ? new BtcClient({ host: config.fallbackRpcUrl })
        : undefined,
    axios,
    openPersister,
});

main();
