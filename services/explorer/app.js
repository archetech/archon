import express from 'express';
import path from 'path';

// The path the explorer is served under, from VITE_EXPLORER_BASE: a leading
// slash and no trailing one, or '' when it is served at the root. It must
// match the `base` the bundle was built with, or the asset URLs baked into
// index.html will not resolve, so an unset or empty value means `/explorer/`,
// as it does in vite.config.ts, and only an explicit `/` serves at the root.
export function basePath(value) {
    const trimmed = (value || '/explorer/').replace(/^\/+|\/+$/g, '');

    return trimmed ? `/${trimmed}` : '';
}

// The explorer's server: its version, its runtime configuration, and the
// built bundle in `dist` under `base`, with every other path under `base`
// answered with index.html for the client-side router.
export function createApp({ base, dist, version, commit, env = process.env }) {
    const app = express();

    function serveVersion(_req, res) {
        res.json({ version, commit });
    }

    // At the root as well as under the prefix: the container healthcheck hits
    // /version directly and should not have to know the prefix.
    app.get('/version', serveVersion);
    if (base) {
        app.get(`${base}/version`, serveVersion);
    }

    // The gatekeeper and search URLs the browser should call. These used to be baked
    // into the bundle and defaulted to loopback, which meant a publicly served
    // explorer sent every visitor to their own machine. Served at runtime instead so
    // one image works for both a local node and a public deployment.
    app.get(`${base}/config.json`, (_req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({
            gatekeeperUrl: env.ARCHON_EXPLORER_GATEKEEPER_URL || env.VITE_GATEKEEPER_URL || '',
            searchServerUrl: env.ARCHON_EXPLORER_SEARCH_URL || env.VITE_SEARCH_SERVER || '',
        });
    });

    if (base) {
        // Add the trailing slash to the bare prefix, keeping any query string.
        // Anything resolving relative URLs from the page would otherwise resolve
        // them one level too high. Express matches `${base}` with or without a
        // trailing slash, so the path is checked here: `${base}/` goes on to the
        // bundle.
        app.get(base, (req, res, next) => {
            const url = new URL(req.originalUrl, 'http://explorer');

            if (url.pathname !== base) {
                return next();
            }
            res.redirect(`${base}/${url.search}`);
        });

        // Reaching the container directly on :4000 should still land somewhere useful.
        app.get('/', (_req, res) => {
            res.redirect(`${base}/`);
        });
    }

    app.use(base || '/', express.static(dist));

    // Anything under the prefix is a client-side route.
    app.get(`${base}{/*path}`, (_req, res) => {
        res.sendFile(path.join(dist, 'index.html'));
    });

    return app;
}
