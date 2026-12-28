import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { createApi } from './api';
import { basesAt, setRoot } from './route';
import 'katex/dist/katex.min.css';
import './styles.css';

// The pages' files are beside this script's directory, whatever address the
// page was opened at: a link to a publication is a path under theirs.
const root = new URL('../', import.meta.url).pathname;

setRoot(root);

// The service, and the indexer and the node as the service passes them on,
// all under the path the pages are served from. The settings are for running
// the pages apart from the service, as in development.
const bases = basesAt(root);
const api = createApi({
    memepool: import.meta.env.VITE_MEMEPOOL_URL ?? bases.memepool,
    memeplex: import.meta.env.VITE_MEMEPLEX_URL ?? bases.memeplex,
    node: import.meta.env.VITE_NODE_URL ?? bases.node,
});

createRoot(document.getElementById('root')!).render(<StrictMode><App api={api} /></StrictMode>);
