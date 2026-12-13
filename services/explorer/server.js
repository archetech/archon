import path from 'path';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { basePath, createApp } from './app.js';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const port = process.env.VITE_EXPLORER_PORT || 4000;
const base = basePath(process.env.VITE_EXPLORER_BASE);

let version = 'unknown';
const commit = (process.env.GIT_COMMIT || 'unknown').slice(0, 7);

try {
    const pkg = JSON.parse(await readFile(path.join(__dirname, 'package.json'), 'utf-8'));
    version = pkg.version;
} catch {
    console.warn('Failed to read package.json, using unknown version');
}

const app = createApp({ base, dist: path.join(__dirname, 'dist'), version, commit });

app.listen(port, () => {
    console.log(`Explorer v${version} (${commit}) running at http://localhost:${port}${base}/`);
});
