import dotenv from 'dotenv';

dotenv.config();

function csvEnv(name) {
    return process.env[name]
        ? process.env[name].split(',').map(item => item.trim()).filter(Boolean)
        : undefined;
}

const config = {
    port: process.env.ARCHON_GATEKEEPER_PORT ? parseInt(process.env.ARCHON_GATEKEEPER_PORT) : 4224,
    bindAddress: process.env.ARCHON_BIND_ADDRESS || '0.0.0.0',
    db: process.env.ARCHON_GATEKEEPER_DB || 'redis',
    ipfsURL: process.env.ARCHON_IPFS_URL || 'http://localhost:5001/api/v0',
    didPrefix: process.env.ARCHON_GATEKEEPER_DID_PREFIX || 'did:cid',
    registries: csvEnv('ARCHON_GATEKEEPER_REGISTRIES'),
    registriesPin: csvEnv('ARCHON_GATEKEEPER_REGISTRIES_PIN') || [],
    maxQueueSize: process.env.ARCHON_GATEKEEPER_MAX_QUEUE_SIZE ? parseInt(process.env.ARCHON_GATEKEEPER_MAX_QUEUE_SIZE) : 10000,
    jsonLimit: process.env.ARCHON_GATEKEEPER_JSON_LIMIT || '4mb',
    uploadLimit: process.env.ARCHON_GATEKEEPER_UPLOAD_LIMIT || '10mb',
    downloadLimit: process.env.ARCHON_GATEKEEPER_DOWNLOAD_LIMIT || '10mb',
    gcInterval: process.env.ARCHON_GATEKEEPER_GC_INTERVAL ? parseInt(process.env.ARCHON_GATEKEEPER_GC_INTERVAL) : 60,
    statusInterval: process.env.ARCHON_GATEKEEPER_STATUS_INTERVAL ? parseInt(process.env.ARCHON_GATEKEEPER_STATUS_INTERVAL) : 1,
    adminApiKey: process.env.ARCHON_ADMIN_API_KEY || '',
    fallbackURL: process.env.ARCHON_GATEKEEPER_FALLBACK_URL || 'https://dev.uniresolver.io',
    fallbackTimeout: process.env.ARCHON_GATEKEEPER_FALLBACK_TIMEOUT ? parseInt(process.env.ARCHON_GATEKEEPER_FALLBACK_TIMEOUT) : 5000,
    confirmFallbackURL: process.env.ARCHON_GATEKEEPER_CONFIRM_FALLBACK_URL || '',
};

export default config;
