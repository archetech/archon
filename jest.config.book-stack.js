// The book's examples that run against the test stack (tests/book/stack.test.ts),
// with the unit config's mapping of each package to its source, so they need
// no build. Run after start-node-ci and tests/book/start-stack.sh.
import base from './jest.config.js';

const config = {
    ...base,
    testMatch: ['<rootDir>/tests/book/stack.test.ts'],
    testPathIgnorePatterns: ['/node_modules/'],
    testTimeout: 60000,
};

export default config;
