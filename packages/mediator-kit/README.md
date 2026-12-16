# @didcid/mediator-kit

Helpers used by more than one mediator or mediator wallet service under
`services/mediators`: batch planning, fee rates, reorganization handling,
rescan floors, wallet keys, funding and readiness checks, and URL redaction.

Import a module by its file name, for example
`import { planAnchor } from '@didcid/mediator-kit/batch'`.

A helper belongs here when two or more mediator packages need it. A helper
used by only one mediator stays in that mediator's `src/`.

The package is private: Lerna never publishes it. The mediators resolve it
through the root `node_modules`, which each mediator Dockerfile installs and
builds with the root `npm run build` before building the mediator.

Modules here import only Node built-ins. A third-party library imported here
would resolve from the root `node_modules` instead of the version the
consuming mediator installs.
