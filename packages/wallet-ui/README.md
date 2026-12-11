# @didcid/wallet-ui

React components and contexts shared by `apps/react-wallet` and
`apps/browser-extension`, which were previously two full copies of the same UI
(#894).

## Consumed as source, not as a build

The apps alias this package to `src/` and let their own Vite build compile the
TSX. There is no `dist/`, no build step, and nothing to rebuild between editing
a component and seeing it in either wallet.

## It declares no dependencies

React and MUI come from whichever app is building, resolved through that app's
bundler alias and `dedupe` list. Declaring them here — even as peers — makes
`npm ci` demand MUI's whole transitive tree in the root lockfile, and installing
them puts a *second* copy of React and MUI at the repo root. Two MUI instances
in one bundle means two emotion caches and broken theming.

## What belongs here

Components that are **presentational**: they render, they call handlers, and
they reach only for other shared code. Anything a component needs from its host
— platform capabilities, app state, navigation — is passed in.

The wallets differ in what their platform can do. react-wallet is a Capacitor
app with a camera and a notch; browser-extension is a chrome extension with
neither, and with chrome APIs the wallet does not have. A component that reaches
for one of those directly cannot be shared, so the capability is injected
instead: `SnackbarProvider` takes a `topOffset` because only react-wallet has a
safe-area inset to honour.

## What is deliberately not here

Four files stay as two copies, and will:

- **UIContext** — the two wallets model different UIs. The extension coordinates
  a popup with a full-page view (RefreshMode, chrome.tabs, an auth context);
  react-wallet has one window and its own deep-link pendings. Everything
  underneath that -- the wallet-data layer -- is in `useWalletData` here.
- **ContextProviders** — each app's composition root, where its own hosts,
  capabilities and seams are wired.
- **SettingsTab** — configures the host: its version, its theme toggle, where it
  keeps the gatekeeper URL.
- **WalletTab** — the host's storage and files: Capacitor filesystem and share
  on one side, chrome.storage and a blob download on the other.

Sharing any of them would produce a file made mostly of questions about which
host is running, which is worse than two files that each say one thing.

## Capabilities are a two-sided contract

A capability is only half done when the host supplies it. Review of the first
pass found three failures of the other half, all of them silent:

- `requestRefresh` was supplied and never called, so mutations from the
  extension's popup stopped refreshing its open full-page view.
- `scanQr` was consumed with `scanQr?.()` while the button rendered
  unconditionally, so the extension offered a control that could only report a
  failed scan. If a capability can be absent, hide the affordance.
- the refresh interval was read from `localStorage` by shared code on the
  assumption both wallets stored it there. They use the same *key* in different
  *storage* -- the extension's is `chrome.storage.sync`, and asynchronous -- so
  the extension silently got the default forever. It is a capability now.

None of these broke a build or a type. Assume anything a host does differently
is invisible to tooling and check both sides by hand.

## What does not belong here

Anything importing `@capacitor/*`, `chrome.*`, or an app's own context. Those
are host concerns; a shared component receives their results as props.

## Shared Cashu view

`@didcid/wallet-ui/cashu` exports `CashuView`, used by `CashuTab` in the wallets and
by `CashuPanel` in `@didcid/keymaster-ui`. Like the repair dialog, it imports only
React/MUI, `qrcode.react` and type-only client contracts. The host supplies the
Keymaster methods and its own notifications, and keys the view by identity.

## Shared grants view

`@didcid/wallet-ui/grants` exports `GrantsView`, the Grants section of the wallets'
Auth tab, used by `GrantsTab` in the wallets and by `GrantsPanel` in
`@didcid/keymaster-ui`. It reads a request and a grant with the helpers in
`@didcid/keymaster/grant`, which hold no key and reach no node, and is handed the
Keymaster methods it calls and its host's notifications. The host keys it by
identity.

The review of a request offers each registry the request lists and the node
supports, all ticked, and approving creates one grant on each registry still
ticked, with the same actions and expiry. If a creation fails, the grants
already made are kept and marked as created, and approving again creates only
the rest. Grants for one app that answer the same request with the same scope
are listed as one entry, with each registry's state and a Revoke button for each.
Change applies to every grant in the entry, and Revoke All revokes each one.

## Shared DID repair dialog

`@didcid/wallet-ui/did-repair` exports the standalone `DIDRepairDialog` used by
both wallet hosts and `@didcid/keymaster-ui`. This entry point imports only
React/MUI and type-only client contracts, so demo clients do not load wallet
providers or Keymaster runtimes. The host supplies check/repair callbacks;
Keymaster owns all repair decisions.

Opening the dialog only checks the latest DID. A user must review the proposed
changes and select Repair DID to submit an update. Related controller DIDs are
checked separately, and accepted/pending/confirmed results stay distinct.
