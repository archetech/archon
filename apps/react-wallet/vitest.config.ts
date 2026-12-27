import path from 'path';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// Extends the app's own vite config rather than restating it, so the fifteen
// package aliases and the React/MUI dedupe list apply here exactly as they do
// in a real build. Restating them is how a render test ends up loading a second
// copy of React and failing for a reason that has nothing to do with the app.
export default mergeConfig(viteConfig, defineConfig({
    // packages/wallet-ui has no tsconfig of its own, so esbuild finds no `jsx`
    // setting for its files and falls back to the classic transform -- which
    // needs React in scope and throws "React is not defined" the moment one of
    // its components renders. The real builds avoid this because
    // @vitejs/plugin-react babel-transforms them; saying it explicitly here
    // keeps the test path from depending on that.
    esbuild: { jsx: 'automatic' },
    resolve: {
        // A list, because merging one goes ahead of the app's aliases, where a
        // merged object would leave `@didcid/wallet-ui` to match first.
        alias: [
            // The app aliases `buffer` to the browser polyfill, whose Buffer is
            // not the Uint8Array that @noble/hashes accepts once bip39 hands a
            // seed to the HD key derivation -- it fails with "Uint8Array
            // expected" before a wallet can be created. Under Node the native
            // Buffer already is one, so the polyfill is only in the way here.
            { find: 'buffer', replacement: 'node:buffer' },
            // The UR library's CommonJS build requires cborg, which ships as ES
            // modules only, so it cannot load under Node. Its ES build, which
            // the app's bundle uses through the `module` field, can.
            { find: '@gandlaf21/bc-ur', replacement: path.resolve(__dirname, 'node_modules/@gandlaf21/bc-ur/dist/lib/es6/index.js') },
            // The app imports the shared UI whole. KeymasterUI, which a test mounts
            // here, imports these entry points of it.
            { find: '@didcid/wallet-ui/did-repair', replacement: path.resolve(__dirname, '../../packages/wallet-ui/src/components/DIDRepairDialog.tsx') },
            { find: '@didcid/wallet-ui/cashu', replacement: path.resolve(__dirname, '../../packages/wallet-ui/src/components/CashuView.tsx') },
            { find: '@didcid/wallet-ui/grants', replacement: path.resolve(__dirname, '../../packages/wallet-ui/src/components/GrantsView.tsx') },
            { find: '@didcid/wallet-ui/wallet-check', replacement: path.resolve(__dirname, '../../packages/wallet-ui/src/utils/walletCheck.ts') },
        ],
    },
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
        setupFiles: ['./src/test/setup.ts'],
        // Its ES build is plain `.js` in a package not marked as a module, so
        // vite has to transform it rather than hand it to Node.
        server: { deps: { inline: ['@gandlaf21/bc-ur'] } },
        // These mount real provider trees; a hang should fail rather than sit.
        testTimeout: 15000,
        // The render tests are the only ones that load the shared wallet UI,
        // so its coverage comes from here and is merged into the repo report
        // by the unit-test workflow. Every wallet-ui source file is listed, so
        // one no render reaches counts as 0% rather than going unseen.
        coverage: {
            provider: 'istanbul',
            include: ['../../packages/wallet-ui/src/**/*.{ts,tsx}'],
            exclude: ['../../packages/wallet-ui/src/index.ts'],
            allowExternal: true,
            reporter: ['json', 'text-summary'],
            reportsDirectory: './coverage',
        },
    },
}));
