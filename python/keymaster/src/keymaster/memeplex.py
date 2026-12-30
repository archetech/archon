"""Publishing Memeplex objects as the current identity: under its own key, as
the author, or under a grant from a user to it, as that user's client
(docs/plans/memeplex-reference-1436.md).

This is packages/keymaster/src/memeplex.ts for the Python port, with the parts
of the client library in packages/memeplex/src/client.ts that it uses. The
checks are the client library's: the object is valid, it is on a registry
Memeplex permits, a grant's scope allows its kind, and only its holder changes
it. Whether the verifier attributes an object is not consulted here, and
nothing here depends on the attribution rules; ``status`` asks the node's
indexer. So ``continue_object`` continues the object it is given and does not
look for the head of its publication, which the indexer reports. Each refusal is worded as the TypeScript port words it.
"""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import re
from typing import TYPE_CHECKING, Any

from .errors import KeymasterError
from .grant import GRANT_LINK_PREFIX, JS_WHITESPACE, anchored_on
from .memeplex_documents import PAPER_FILE_PROBLEM, paper_file_type, read_collection_or_why, read_feed_or_why
from .memeplex_validate import (
    PERMITTED_REGISTRIES,
    action_for,
    is_permitted,
    validate_grant,
    validate_grant_request,
    validate_object,
)

if TYPE_CHECKING:
    from .core import Keymaster

# The kinds that have a body, and what stands for the reference to a body
# while the object is checked, before the body is stored.
# The kinds that refer to a body as their ``content``, the type of each body
# and, for a feed or a collection, the rules its JSON document must follow.
BODIES: dict[str, tuple[str, Any]] = {
    "post": ("text/markdown", None),
    "paper": ("text/markdown", None),
    "feed": ("application/json", read_feed_or_why),
    "collection": ("application/json", read_collection_or_why),
}
# What stands for the reference to a body while the object is checked,
# before the body is stored.
UNSTORED = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
# A paper's files, which options ``pdf`` and ``source`` carry as base64.
PAPER_FILES = ("pdf", "source")
# Standard base64 with its padding, and nothing else, so that both ports
# read the same bytes from the same text.
BASE64 = re.compile(r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")

# Where a grant request is made, and how long it stays valid. A request is not
# a publication: it need not be on a chain, and a wallet reads it once.
REQUEST_REGISTRY = "hyperswarm"
REQUEST_LIFETIME = timedelta(hours=1)

_DID = re.compile(r"did:[a-z0-9]+:[A-Za-z0-9._:%-]+")

# Stands for a member an object does not have, where None is JSON null.
_ABSENT = object()


class MemeplexUnavailableError(KeymasterError):
    """The node cannot say whether a Memeplex object counts: its Gatekeeper
    connection is not Drawbridge, it runs no Memeplex indexer, or the indexer
    did not answer."""

    type = "Memeplex indexer unavailable"

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(f"{self.type}: {detail}" if detail else self.type)


class MemeplexClientError(Exception):
    """Why the client would not do what it was asked: the object is not one
    the rules allow (``invalid``), or the node would not take the operation
    (``refused``)."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def _invalid_parameter(detail: str) -> KeymasterError:
    return KeymasterError(f"Invalid parameter: {detail}")


def _keymaster_error(detail: str) -> KeymasterError:
    return KeymasterError(f"Keymaster: {detail}")


def _truthy(value: Any) -> bool:
    """Whether JavaScript reads a JSON value as true: an empty list or object
    is true there."""
    if value is None or value is False:
        return False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0 and value == value
    if isinstance(value, str):
        return value != ""
    return True


def _iso_now_plus(delta: timedelta) -> str:
    """An instant as JavaScript's toISOString writes it."""
    instant = datetime.now(timezone.utc) + delta
    return instant.strftime("%Y-%m-%dT%H:%M:%S.") + f"{instant.microsecond // 1000:03d}Z"


def allows(grant: dict[str, Any], kind: Any) -> bool:
    """Whether a grant's scope lets a client create an object of a kind. A
    scope that lists no actions is every core kind, and no other."""
    action = action_for(kind)
    actions = grant.get("actions")
    return action is not None and (actions is None or action in actions)


def grant_link(request: str) -> str:
    if not _DID.fullmatch(request):
        raise ValueError("a grant link names the DID of a grant request")
    return GRANT_LINK_PREFIX + request


def _memeplex_of(version: Any) -> Any:
    data = version.get("didDocumentData") if isinstance(version, dict) else None
    return data.get("memeplex") if isinstance(data, dict) else None


def _deactivated(version: Any) -> bool:
    metadata = version.get("didDocumentMetadata") if isinstance(version, dict) else None
    return isinstance(metadata, dict) and _truthy(metadata.get("deactivated"))


def holder_of(versions: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Who holds the object whose versions these are, or None when they hold
    no object: its author, as its creation names them, and the controller and
    grant (none under the author's own key) of its last version that is not a
    deletion, with the registry it was created on. A deletion clears a DID's
    document, so the holder is read from the last version before it."""
    created = _memeplex_of(versions[0]) if versions else None
    version = next((each for each in reversed(versions) if not _deactivated(each)), None)
    held = _memeplex_of(version)

    if not isinstance(created, dict) or not isinstance(created.get("author"), str) or not isinstance(held, dict):
        return None

    controller = ((version or {}).get("didDocument") or {}).get("controller")
    registry = (versions[0].get("didDocumentRegistration") or {}).get("registry")
    holder: dict[str, Any] = {"author": created["author"]}
    if isinstance(controller, str):
        holder["controller"] = controller
    if isinstance(held.get("grant"), str):
        holder["grant"] = held["grant"]
    if isinstance(registry, str):
        holder["registry"] = registry
    return holder


def _fixed(created: dict[str, Any], memeplex: dict[str, Any]) -> None:
    """Refuses an edit that changes what is fixed at an object's creation."""
    for field in ("author", "kind", "target", "continues", "continuesVersion"):
        if created.get(field, _ABSENT) != memeplex.get(field, _ABSENT):
            raise MemeplexClientError("invalid", f"an edit cannot change an object's {field}")


def _carried(created: dict[str, Any], fields: dict[str, Any]) -> dict[str, Any]:
    """The fields of an edit, with what the object's creation says it
    continues when the edit does not say: a caller edits a continuation as it
    edits any object, without stating what it continues."""
    if "continues" in created and "continues" not in fields and "continuesVersion" not in fields:
        return {**fields, "continues": created["continues"], "continuesVersion": created.get("continuesVersion")}
    return fields


class MemeplexClient:
    """What a Memeplex client does through a Keymaster that holds its identity
    and the Gatekeeper it reads from: the parts of MemeplexClient in
    @didcid/memeplex/client that the Keymaster operations use."""

    def __init__(self, keymaster: Keymaster, gatekeeper: Any, identity: str) -> None:
        self.keymaster = keymaster
        self.gatekeeper = gatekeeper
        self.identity = identity

    async def did(self) -> str:
        did = ((await self.keymaster.resolve_did(self.identity)).get("didDocument") or {}).get("id")
        if not did:
            raise ValueError(f"no DID for the identity {self.identity}")
        return did

    async def request_grant(self, asked: dict[str, Any]) -> dict[str, Any]:
        """Creates a grant request, an asset of the client's that a wallet
        resolves, on hyperswarm and valid for an hour, and gives its DID, the
        request and the link that presents it."""
        request: dict[str, Any] = {"v": 1, "name": asked["name"]}
        if _truthy(asked.get("actions")):
            request["actions"] = asked["actions"]
        request["registries"] = asked["registries"]
        validity = validate_grant_request(request)
        if validity != "valid":
            raise MemeplexClientError("invalid", f"not a valid grant request: {validity}")

        did = await self.keymaster.create_asset({"memeplexGrantRequest": request}, {
            "registry": REQUEST_REGISTRY,
            "validUntil": _iso_now_plus(REQUEST_LIFETIME),
            "controller": self.identity,
        })
        return {"did": did, "request": request, "link": grant_link(did)}

    async def versions(self, did: str) -> list[dict[str, Any]]:
        """The versions of a DID, oldest first, as the Gatekeeper resolves them."""
        histories = await self.gatekeeper.resolve_versions([did])
        return histories[0] if histories else []

    async def _holding(self, did: str) -> dict[str, Any]:
        """An object as it was created and as its latest version holds it. This
        reads the object's versions and nothing else: whether the verifier
        attributes them is not consulted, so the holder of an object the
        verifier never attributes can still change it, and the change counts
        for nothing."""
        versions = await self.versions(did)
        version = versions[-1] if versions else None
        held = holder_of(versions)
        latest = _memeplex_of(version)

        if not held or not isinstance(latest, dict) or _deactivated(version):
            raise MemeplexClientError("invalid", f"{did} is not a published object")

        return {**held, "created": _memeplex_of(versions[0]), "latest": latest, "version": version}

    async def grant_of(self, did: str) -> str | None:
        """The grant an object is held under now, or None for one held under
        its author's own key."""
        return (await self._holding(did)).get("grant")

    def _stated(self, grant: dict[str, Any], fields: dict[str, Any]) -> dict[str, Any]:
        memeplex = {**fields, "v": 1, "author": grant["user"], "grant": grant["did"]}
        validity = validate_object(memeplex)
        if validity != "valid":
            raise MemeplexClientError("invalid", f"not a valid {fields['kind']}: {validity}")
        return memeplex

    def _own_stated(self, author: str, fields: dict[str, Any]) -> dict[str, Any]:
        memeplex = {key: value for key, value in fields.items() if key != "grant"}
        memeplex = {**memeplex, "v": 1, "author": author}
        validity = validate_object(memeplex)
        if validity != "valid":
            raise MemeplexClientError("invalid", f"not a valid {fields['kind']}: {validity}")
        return memeplex

    async def check(self, grant: dict[str, Any], fields: dict[str, Any], did: str | None = None) -> dict[str, Any]:
        """What ``publish`` would create for an object, or ``edit`` would write
        for the object ``did``, refusing what they refuse and writing nothing."""
        if did is None:
            memeplex = self._stated(grant, fields)
            if not allows(grant, fields["kind"]):
                raise MemeplexClientError("invalid", f"the grant does not allow a {fields['kind']}")
            return memeplex

        held = await self._holding(did)
        memeplex = self._stated(grant, _carried(held["created"], fields))
        _fixed(held["created"], memeplex)
        if held.get("grant", _ABSENT) != memeplex.get("grant", _ABSENT):
            raise MemeplexClientError("invalid", "an edit cannot change an object's grant")
        if held.get("controller") != await self.did():
            raise MemeplexClientError("invalid", f"{did} is not held by this client")
        return memeplex

    async def publish(self, grant: dict[str, Any], fields: dict[str, Any]) -> str:
        memeplex = await self.check(grant, fields)
        return await self.keymaster.create_asset(
            {"memeplex": memeplex}, {"registry": grant["registry"], "controller": self.identity},
        )

    async def edit(self, did: str, grant: dict[str, Any], fields: dict[str, Any]) -> None:
        memeplex = await self.check(grant, fields, did)
        if not await self.keymaster.merge_data(did, {"memeplex": memeplex}):
            raise MemeplexClientError("refused", "the node did not accept the edit")

    async def withdraw(self, did: str, grant: dict[str, Any]) -> None:
        held = await self._holding(did)
        if (
            held["created"].get("author") != grant["user"]
            or held.get("grant") != grant["did"]
            or held.get("controller") != await self.did()
        ):
            raise MemeplexClientError("invalid", f"{did} is not held under this grant")
        if not await self.keymaster.revoke_did(did):
            raise MemeplexClientError("refused", "the node did not accept the withdrawal")

    async def publish_own(self, registry: Any, fields: dict[str, Any]) -> str:
        if not is_permitted(registry):
            raise MemeplexClientError("invalid", f"{registry} is not a registry an object may be published on")
        memeplex = await self.check_own(fields)
        return await self.keymaster.create_asset({"memeplex": memeplex}, {"registry": registry, "controller": self.identity})

    async def check_own(self, fields: dict[str, Any], did: str | None = None) -> dict[str, Any]:
        """What ``publish_own`` would create for an object, or ``edit_own``
        would write for the object ``did``, refusing what they refuse but the
        registry, and writing nothing."""
        author = await self.did()
        held = None if did is None else await self._own_held(did, author)
        memeplex = self._own_stated(author, _carried(held["created"], fields) if held else fields)
        if held:
            _fixed(held["created"], memeplex)
        return memeplex

    async def edit_own(self, did: str, fields: dict[str, Any]) -> None:
        memeplex = await self.check_own(fields, did)
        if not await self.keymaster.merge_data(did, {"memeplex": memeplex}):
            raise MemeplexClientError("refused", "the node did not accept the edit")

    async def withdraw_own(self, did: str) -> None:
        await self._own_held(did, await self.did())
        if not await self.keymaster.revoke_did(did):
            raise MemeplexClientError("refused", "the node did not accept the withdrawal")

    async def _own_held(self, did: str, author: str) -> dict[str, Any]:
        """An object, if it is held now under the key of ``author``: it names
        that author, its latest version names no grant, and ``author``
        controls it."""
        held = await self._holding(did)
        if held["created"].get("author") != author or "grant" in held or held.get("controller") != author:
            raise MemeplexClientError("invalid", f"{did} is not held under this identity's own key")
        return held

    async def hand_over_to(self, did: str, grant: dict[str, Any] | None = None) -> None:
        """Hands an object this client holds to its author, with no grant, or
        to the client of ``grant``, whose user, client and registry the caller
        has read from it. It checks that this client holds the object, and
        that the grant is from the object's author and on the object's
        registry, and nothing about whether the grant is in force."""
        me = await self.did()
        held = await self._holding(did)
        author = held["author"]
        controller = author

        if held.get("controller") != me:
            raise MemeplexClientError("invalid", f"{did} is not held by this client")
        if grant is not None:
            if grant["user"] != author:
                raise MemeplexClientError("invalid", f"{grant['did']} is not a grant from the object's author")
            if grant["registry"] != held.get("registry"):
                raise MemeplexClientError("invalid", f"{grant['did']} is not on the object's registry")
            controller = grant["client"]
        # A handover changes the holder: the controller, the grant or both.
        named = None if grant is None else grant["did"]
        if controller == me and named == held.get("grant"):
            raise MemeplexClientError("invalid", f"{did} is held by {controller} under {named or 'no grant'} already")

        memeplex = {key: value for key, value in held["latest"].items() if key != "grant"}
        if grant is not None:
            memeplex["grant"] = grant["did"]
        version = held["version"]
        data = version.get("didDocumentData")
        if not await self.keymaster.update_did(did, {
            "didDocument": {**(version.get("didDocument") or {}), "controller": controller},
            "didDocumentData": {**(data if isinstance(data, dict) else {}), "memeplex": memeplex},
        }):
            raise MemeplexClientError("refused", "the node did not accept the handover")

    async def check_continuation(
        self, did: str, options: dict[str, Any] | None = None, changes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """What ``continue_at`` would create, as ``memeplex`` and ``registry``,
        refusing what it refuses and writing nothing. The version continued
        (``version``, by default the latest that is not a deletion) must be a
        valid object and not a deletion. The new object holds that version's
        fields with ``changes`` applied (a field given as None is removed),
        keeps its author, kind and target, and is on the object's registry,
        which must be a permitted one. A ``grant`` must be to this client, from
        the object's author, on the object's registry, and allow its kind; with
        no grant the client's identity must be the author. Whether the grant
        is in force is the caller's to check."""
        options = options or {}
        version, grant = options.get("version"), options.get("grant")
        versions = await self.versions(did)
        at = len(versions) - 1
        while at >= 0 and (
            _deactivated(versions[at])
            if version is None
            else ((versions[at].get("didDocumentMetadata") or {}).get("versionId") != version)
        ):
            at -= 1

        if version is not None and at < 0:
            raise MemeplexClientError("invalid", f"{version} is not a version of {did}")
        if at < 0 or _deactivated(versions[at]):
            raise MemeplexClientError(
                "invalid", f"{did} is not a published object" if version is None else f"{version} is the deletion of {did}",
            )

        shown = _memeplex_of(versions[at])
        validity = validate_object(shown)
        version_id = (versions[at].get("didDocumentMetadata") or {}).get("versionId")
        if validity != "valid" or not isinstance(shown, dict) or not isinstance(version_id, str):
            at_version = version_id if isinstance(version_id, str) else "that version"
            raise MemeplexClientError("invalid", f"{did} is not a valid Memeplex object at {at_version}: {validity}")

        rest = {key: value for key, value in shown.items() if key not in ("v", "grant", "continues", "continuesVersion")}
        # The version's fields are kept as they are, null ones included; a
        # change to None removes the field.
        fields = dict(rest)
        for key, value in (changes or {}).items():
            if value is None:
                fields.pop(key, None)
            else:
                fields[key] = value

        for field in ("author", "kind", "target"):
            if fields.get(field, _ABSENT) != shown.get(field, _ABSENT):
                raise MemeplexClientError("invalid", f"a continuation cannot change a publication's {field}")

        registry = (versions[0].get("didDocumentRegistration") or {}).get("registry")
        if not is_permitted(registry):
            raise MemeplexClientError("invalid", f"{registry} is not a registry an object may be published on")

        me = await self.did()
        stated = {**fields, "continues": did, "continuesVersion": version_id}

        if grant is None:
            if shown.get("author") != me:
                raise MemeplexClientError("invalid", f"{did} is not a publication of this identity's")
            return {"memeplex": self._own_stated(me, stated), "registry": registry}
        if grant["client"] != me:
            raise MemeplexClientError("invalid", f"{grant['did']} is not a grant to this client")
        if grant["user"] != shown.get("author"):
            raise MemeplexClientError("invalid", f"{grant['did']} is not a grant from the publication's author")
        if grant["registry"] != registry:
            raise MemeplexClientError("invalid", f"{grant['did']} is not on the publication's registry")
        if not allows(grant, shown.get("kind")):
            raise MemeplexClientError("invalid", f"the grant does not allow a {shown.get('kind')}")
        return {"memeplex": self._stated(grant, stated), "registry": registry}

    async def continue_at(
        self, did: str, options: dict[str, Any] | None = None, changes: dict[str, Any] | None = None,
    ) -> str:
        """Creates an object that continues the object ``did`` at a version of
        it, under ``grant`` or, with none, under the client's own key, and
        returns its DID. It reads only the versions of ``did``: whether the
        verifier attributes them, or whether ``did`` is the head of its
        publication, is not consulted, and a continuation of an object that is
        not the head, or of a version that is not attributed, is created and
        does not count."""
        checked = await self.check_continuation(did, options, changes)
        return await self.keymaster.create_asset(
            {"memeplex": checked["memeplex"]}, {"registry": checked["registry"], "controller": self.identity},
        )


class Memeplex:
    """The Memeplex operations of a Keymaster, as an identity of its wallet,
    by default the current one."""

    def __init__(self, keymaster: Keymaster) -> None:
        self.keymaster = keymaster

    @property
    def gatekeeper(self) -> Any:
        return self.keymaster.gatekeeper

    async def _client(self, identity: Any = None) -> tuple[MemeplexClient, str]:
        """A client acting as the identity named, or the current identity when
        none is, and its DID. Naming one changes nothing in the wallet, so
        other users of the wallet are not affected."""
        if identity is not None and (not isinstance(identity, str) or identity == ""):
            raise _invalid_parameter("options.identity: the name or DID of an identity in the wallet is needed")
        me = (await self.keymaster.fetch_id_info(identity))["did"]
        return MemeplexClient(self.keymaster, self.gatekeeper, me), me

    @staticmethod
    async def _run(work: Any) -> Any:
        """Runs a client operation, reporting what it refuses as a Keymaster
        error. One the node refused is False."""
        try:
            result = await work
        except MemeplexClientError as error:
            if error.reason == "refused":
                return False
            raise _invalid_parameter(str(error)) from error
        return result

    @staticmethod
    def _fields(fields: Any) -> dict[str, Any]:
        if not isinstance(fields, dict) or not isinstance(fields.get("kind"), str):
            raise _invalid_parameter("object: an object with a kind is needed")
        return fields

    async def _lookup(self, identifier: Any, label: str) -> str:
        if not isinstance(identifier, str) or identifier == "":
            raise _invalid_parameter(f"{label}: a DID or an alias is needed")
        did = await self.keymaster.lookup_did(identifier)
        if not did.startswith("did:"):
            from .core import UnknownIDError

            raise UnknownIDError("Unknown ID")
        return did

    async def _read_grant(self, identifier: Any) -> dict[str, Any]:
        """A grant from its asset: the creation's controller is the user, and
        its ``memeplexGrant`` names the client; the latest version states the
        scope. Whether the grant confers authority, and when, is the
        verifier's to say, and is not read here."""
        did = await self._lookup(identifier, "grant")
        histories = await self.gatekeeper.resolve_versions([did])
        versions = (histories[0] if histories else None) or []
        creation = versions[0] if versions else None
        user = ((creation or {}).get("didDocument") or {}).get("controller")
        data = (creation or {}).get("didDocumentData")
        granted = data.get("memeplexGrant") if isinstance(data, dict) else None

        if (
            not creation
            or (creation.get("didDocumentRegistration") or {}).get("type") != "asset"
            or not isinstance(user, str)
            or validate_grant(granted) != "valid"
        ):
            raise _invalid_parameter(f"grant: {did} is not a Memeplex grant")

        latest = versions[-1]
        deleted = (latest.get("didDocumentMetadata") or {}).get("deactivated") is True
        scope = granted
        if not deleted:
            latest_data = latest.get("didDocumentData")
            stated = latest_data.get("memeplexGrant") if isinstance(latest_data, dict) else None
            scope = granted if stated is None else stated

        grant: dict[str, Any] = {
            "did": did,
            "user": user,
            "client": granted["client"],
            "registry": (creation.get("didDocumentRegistration") or {}).get("registry"),
        }
        if isinstance(scope, dict) and isinstance(scope.get("actions"), list):
            grant["actions"] = scope["actions"]
        grant["creation"] = creation
        grant["deleted"] = deleted
        return grant

    async def _grant_to_me(self, identifier: Any, me: str) -> dict[str, Any]:
        grant = await self._read_grant(identifier)
        if grant["client"] != me:
            raise _invalid_parameter(f"grant: {grant['did']} is a grant to {grant['client']}, not to the identity")
        return grant

    @staticmethod
    def _live(grant: dict[str, Any]) -> dict[str, Any]:
        """A grant that an object can be put under: not revoked, on a
        permitted registry, and anchored there, since an object or a handover
        anchored no later than its grant is never attributed."""
        if grant["deleted"]:
            raise _invalid_parameter(f"grant: {grant['did']} is revoked")
        if not is_permitted(grant["registry"]):
            raise _invalid_parameter(
                f"grant: {grant['did']} is on {grant['registry']}, which is not a registry an object may be published on"
            )
        if not anchored_on(grant["creation"], grant["registry"]):
            raise _invalid_parameter(f"grant: {grant['did']} is not anchored on {grant['registry']} yet")
        return grant

    async def _with_target_version(self, fields: dict[str, Any], current: Any = None) -> dict[str, Any]:
        """The fields with a response's ``targetVersion``, when it names a
        ``target`` and no version of it: the version ``current`` names when it
        has the same target, and otherwise the target's latest version on the
        node."""
        target = fields.get("target")
        if not isinstance(target, str) or "targetVersion" in fields:
            return fields
        if isinstance(current, dict) and current.get("target") == target and isinstance(current.get("targetVersion"), str):
            return {**fields, "targetVersion": current["targetVersion"]}

        version_id = None
        try:
            version_id = ((await self.keymaster.resolve_did(target)).get("didDocumentMetadata") or {}).get("versionId")
        except KeymasterError:
            pass
        if not _truthy(version_id):
            raise _invalid_parameter(f"object.target: the node resolves no version of {target}")
        return {**fields, "targetVersion": version_id}

    async def _with_stored(self, fields: dict[str, Any], options: dict[str, Any], check: Any) -> dict[str, Any]:
        """The fields with what the options carry stored on the node and
        referred to: ``body`` as ``content``, the Markdown text of a post or
        paper or the JSON document of a feed or a collection, stored exactly
        as given; and a paper's ``pdf`` and ``source``, given as base64, as
        ``pdf`` and ``source``, with the type their bytes show. A document
        that breaks a rule of its kind is refused, since a reader ignores it,
        and so is a file that is not what its option names. ``check`` refuses
        what the operation would refuse, so that nothing is stored for an
        object that would not be published: what is stored is pinned, and
        nothing unpins it."""
        body = options.get("body")
        store: list[tuple[str, str, int, Any]] = []

        if body is not None:
            if not isinstance(body, str) or len(body) == 0:
                raise _invalid_parameter(
                    "options.body: the text of a post or paper, or the JSON document of a feed or collection, is needed"
                )
            if fields["kind"] not in BODIES:
                raise _invalid_parameter(f"options.body: a {fields['kind']} has no body")

            body_type, read = BODIES[fields["kind"]]
            if read is not None:
                problem = read(body).get("problem")
                if problem is not None:
                    raise _invalid_parameter(f"options.body: {problem}")
            store.append(("content", body_type, len(body.encode("utf-8")), lambda text=body: self.gatekeeper.add_text(text)))

        for file in PAPER_FILES:
            given = options.get(file)
            if given is None:
                continue
            if not isinstance(given, str) or given == "" or BASE64.fullmatch(given) is None:
                raise _invalid_parameter(f"options.{file}: the file's bytes in base64 are needed")
            if fields["kind"] != "paper":
                raise _invalid_parameter(f"options.{file}: a {fields['kind']} has no {'PDF' if file == 'pdf' else 'source'}")

            data = base64.b64decode(given, validate=True)
            file_type = paper_file_type(file, data)
            if file_type is None:
                raise _invalid_parameter(f"options.{file}: {PAPER_FILE_PROBLEM[file]}")
            store.append((file, file_type, len(data), lambda data=data: self.gatekeeper.add_data(data)))

        if not store:
            return fields

        placeholders = {field: {"cid": UNSTORED, "type": kind, "bytes": size} for field, kind, size, _ in store}
        await self._run(check({**fields, **placeholders}))
        stored = {}
        for field, kind, size, add in store:
            stored[field] = {"cid": await add(), "type": kind, "bytes": size}
        return {**fields, **stored}

    async def request_grant(self, name: Any, options: Any = None) -> dict[str, Any]:
        """Creates a grant request as the identity: an asset on
        hyperswarm, valid for an hour, that a wallet answers with a grant."""
        if not isinstance(name, str) or name.strip(JS_WHITESPACE) == "":
            raise _invalid_parameter("name: the name of the client is needed")

        options = options if isinstance(options, dict) else {}
        registries = options.get("registries")
        actions = options.get("actions")

        if registries is None:
            supported = await self.keymaster.list_registries()
            registries = [registry for registry in PERMITTED_REGISTRIES if registry in supported]
            if not registries:
                raise _invalid_parameter(f"registries: this node supports none of {', '.join(PERMITTED_REGISTRIES)}")
        elif not isinstance(registries, list) or not registries or not all(is_permitted(each) for each in registries):
            raise _invalid_parameter(f"registries: one or more of {', '.join(PERMITTED_REGISTRIES)} are needed")

        client, _ = await self._client(options.get("identity"))
        asked: dict[str, Any] = {"name": name, "registries": registries}
        if actions is not None:
            asked["actions"] = actions
        made = await self._run(client.request_grant(asked))
        if not made:
            raise _keymaster_error("the node did not accept the grant request")
        return {"did": made["did"], "link": made["link"], "request": made["request"]}

    async def publish(self, fields: Any, options: Any = None) -> str:
        """Publishes an object, under a grant to the identity or under
        its own key on a registry. Returns the object's DID."""
        fields = self._fields(fields)
        options = options if isinstance(options, dict) else {}
        grant, registry = options.get("grant"), options.get("registry")

        if (grant is None) == (registry is None):
            raise _invalid_parameter("options: a grant or a registry is needed, and not both")

        client, me = await self._client(options.get("identity"))
        # create_asset puts a local identity's assets on `local` whatever
        # registry is asked for, and Memeplex attributes nothing there.
        mine = await self.keymaster.resolve_did(me, {"confirm": True})
        if (mine.get("didDocumentRegistration") or {}).get("registry") == "local":
            raise _invalid_parameter(
                "the identity is on the local registry, so what it creates is on local,"
                " where Memeplex attributes nothing"
            )
        if grant is not None:
            read = self._live(await self._grant_to_me(grant, me))
            await self._supported(read["registry"])
            if not allows(read, fields["kind"]):
                raise _invalid_parameter(f"grant: {read['did']} does not allow a {fields['kind']}")
            stated = await self._with_stored(
                await self._with_target_version(fields), options, lambda checked: client.check(read, checked),
            )
            published = await self._run(client.publish(read, stated))
        else:
            if not is_permitted(registry):
                raise _invalid_parameter(
                    f"options.registry: {registry} is not a registry an object may be published on"
                    f" ({', '.join(PERMITTED_REGISTRIES)})"
                )
            await self._supported(registry)
            stated = await self._with_stored(
                await self._with_target_version(fields), options, lambda checked: client.check_own(checked),
            )
            published = await self._run(client.publish_own(registry, stated))

        if not published:
            raise _keymaster_error("the node did not accept the object")
        return published

    async def _supported(self, registry: str) -> None:
        """Refuses a registry the node does not anchor on, before a body is
        stored for an object the node would not accept."""
        if registry not in await self.keymaster.list_registries():
            raise _invalid_parameter(f"this node does not support {registry}")

    async def _held_grant(self, client: MemeplexClient, did: str, me: str) -> dict[str, Any] | None:
        """The grant an object is held under at its latest version, read only
        when it is one the identity can act under, or None for an
        object held under a key."""
        held = await self._run(client.grant_of(did))
        if held is None or held is False:
            return None
        grant = await self._read_grant(held)
        if grant["client"] != me:
            raise _invalid_parameter(f"{did} is held by {grant['client']} under {grant['did']}, not by the identity")
        return grant

    async def edit(self, identifier: Any, fields: Any, options: Any = None) -> bool:
        """Replaces an object the identity holds with another version
        of it, under the grant or the key it is held under."""
        fields = self._fields(fields)
        did = await self._lookup(identifier, "did")
        options = options if isinstance(options, dict) else {}
        client, me = await self._client(options.get("identity"))
        grant = await self._held_grant(client, did, me)
        current = None

        if isinstance(fields.get("target"), str) and "targetVersion" not in fields:
            data = (await self.keymaster.resolve_did(did)).get("didDocumentData")
            current = data.get("memeplex") if isinstance(data, dict) else None

        targeted = await self._with_target_version(fields, current)
        if grant:
            stated = await self._with_stored(targeted, options, lambda checked: client.check(grant, checked, did))
            edited = await self._run(client.edit(did, grant, stated))
        else:
            stated = await self._with_stored(targeted, options, lambda checked: client.check_own(checked, did))
            edited = await self._run(client.edit_own(did, stated))
        return edited is not False

    async def withdraw(self, identifier: Any, options: Any = None) -> bool:
        """Withdraws an object the identity holds."""
        did = await self._lookup(identifier, "did")
        options = options if isinstance(options, dict) else {}
        client, me = await self._client(options.get("identity"))
        grant = await self._held_grant(client, did, me)
        withdrawn = await self._run(client.withdraw(did, grant) if grant else client.withdraw_own(did))
        return withdrawn is not False

    async def hand_over(self, identifier: Any, grant: Any = None, options: Any = None) -> bool:
        """Hands an object the identity holds to its author, or to the client
        of a grant from its author on its registry."""
        did = await self._lookup(identifier, "did")
        to = None if grant is None else self._live(await self._read_grant(grant))
        options = options if isinstance(options, dict) else {}
        client, _ = await self._client(options.get("identity"))
        handed = await self._run(client.hand_over_to(did, to))
        return handed is not False

    async def continue_object(self, identifier: Any, options: Any = None) -> str:
        """Creates an object that continues the object ``identifier`` at one
        of its versions, by default its latest that is not a deletion, so that
        the author can go on changing a publication that another client holds.
        Under a grant to the identity, the continuation is published for the
        grant's user; with none, under the identity's own key,
        as the author. It is created on the object's registry, and returns its
        DID.

        It continues the object it is given. Whether that object is the head
        of its publication, and whether the version is attributed, are the
        verifier's to say and are not checked: a continuation of anything else
        is created and does not count. A caller continues the head, which
        ``status`` reports."""
        did = await self._lookup(identifier, "did")
        options = options if isinstance(options, dict) else {}
        grant, version_id, changes = options.get("grant"), options.get("versionId"), options.get("changes")

        if version_id is not None and (not isinstance(version_id, str) or version_id == ""):
            raise _invalid_parameter("options.versionId: a version ID is needed")
        if changes is not None and not isinstance(changes, dict):
            raise _invalid_parameter("options.changes: an object of fields is needed")

        # A field given as None (JSON null) is removed.
        changed = dict(changes or {})
        client, me = await self._client(options.get("identity"))
        mine = await self.keymaster.resolve_did(me, {"confirm": True})
        if (mine.get("didDocumentRegistration") or {}).get("registry") == "local":
            raise _invalid_parameter(
                "the identity is on the local registry, so what it creates is on local,"
                " where Memeplex attributes nothing"
            )

        read = None if grant is None else self._live(await self._grant_to_me(grant, me))
        at: dict[str, Any] = {}
        if version_id:
            at["version"] = version_id
        if read is not None:
            at["grant"] = read

        # The version as it is, under the grant or key, before any change:
        # the registry is the object's, and a body or a file is stored only for a
        # continuation that would be created.
        unchanged = await self._run(client.check_continuation(did, at))
        if not unchanged:
            raise _keymaster_error("the node did not accept the object")
        await self._supported(unchanged["registry"])

        # The version checked is the one continued, even if the object gains
        # a version while a body or a file is stored.
        checked = {**at, "version": unchanged["memeplex"]["continuesVersion"]}
        stated = await self._with_stored(
            {"kind": unchanged["memeplex"]["kind"], **changed}, options,
            lambda fields: client.check_continuation(did, checked, fields),
        )
        continued = await self._run(client.continue_at(did, checked, stated))
        if not continued:
            raise _keymaster_error("the node did not accept the object")
        return continued

    async def status(self, identifier: Any) -> dict[str, Any] | None:
        """What the node's Memeplex indexer reports for an object, read
        through Drawbridge, or None when the indexer has no attributed
        publication of it. For an object that continues another and is not
        part of its publication, it is ``{"state": "none", "did", "continuation"}``,
        with the indexer's reason."""
        read = getattr(self.gatekeeper, "get_memeplex_publication", None)
        if not callable(read):
            raise MemeplexUnavailableError(
                "the Gatekeeper connection is not Drawbridge, which serves the node's Memeplex indexer"
            )

        did = await self._lookup(identifier, "did")
        answer = await read(did)
        status, body = answer["status"], answer["body"]
        reason = body.get("reason") if isinstance(body, dict) else None
        said = ": " + body["error"] if isinstance(body, dict) and isinstance(body.get("error"), str) else ""

        if status == 200:
            if not isinstance(body, dict) or not isinstance(body.get("state"), str):
                raise _keymaster_error("the node's Memeplex indexer answered with something that is not a publication")
            return body
        if status == 404 and reason == "no-publication":
            continuation = body.get("continuation") if isinstance(body, dict) else None
            if not isinstance(continuation, str):
                return None
            return {"state": "none", "did": did, "continuation": continuation}
        if status == 501:
            raise MemeplexUnavailableError("this node runs no Memeplex indexer")
        if status == 404:
            raise MemeplexUnavailableError(
                "this node serves no Memeplex indexer at /memeplex: its Gatekeeper connection is not Drawbridge,"
                " or its Drawbridge does not have the mount"
            )
        if status in (502, 504):
            raise MemeplexUnavailableError("the node's Memeplex indexer did not answer")
        if status == 503:
            raise MemeplexUnavailableError(f"the node's Memeplex indexer is not ready{said}")

        raise _keymaster_error(f"the node's Memeplex indexer answered {status}{said}")
