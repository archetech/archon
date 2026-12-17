"""The reads the Memeplex operations make of a node, against a real HTTP
server, which sees the path as it is sent: the versions of DIDs, and the
node's Memeplex indexer through Drawbridge's ``/memeplex`` mount.
"""

from __future__ import annotations

import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading

import pytest

from keymaster.gatekeeper_client import GatekeeperClient, GatekeeperUnavailableError


@pytest.fixture
def server():
    seen: list[dict] = []
    replies: dict = {}

    class Handler(BaseHTTPRequestHandler):
        def _answer(self) -> None:
            length = int(self.headers.get("content-length") or 0)
            seen.append({"method": self.command, "path": self.path, "body": self.rfile.read(length).decode() if length else None})
            reply = replies.get(self.path, (404, "application/json", b'{"error":"no route"}'))
            # A reply may be a function of the request body.
            status, kind, body = reply(seen[-1]["body"]) if callable(reply) else reply
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = _answer

        def log_message(self, *args) -> None:
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}", seen, replies
    finally:
        httpd.shutdown()
        httpd.server_close()


def call(url, work):
    async def go():
        client = GatekeeperClient(url)
        try:
            return await work(client)
        finally:
            await client.close()

    return asyncio.run(go())


def test_the_versions_of_dids_are_asked_for_in_one_request(server):
    url, seen, replies = server
    versions = [[{"didDocument": {"id": "did:cid:a"}}], []]
    replies["/api/v1/dids/versions"] = (200, "application/json", json.dumps(versions).encode())

    assert call(url, lambda client: client.resolve_versions(["did:cid:a", "did:cid:b"])) == versions
    assert seen == [{"method": "POST", "path": "/api/v1/dids/versions", "body": '{"dids":["did:cid:a","did:cid:b"]}'}]


def test_more_than_100_dids_are_asked_for_in_batches(server):
    url, seen, replies = server
    dids = [f"did:cid:d{i}" for i in range(200)]
    replies["/api/v1/dids/versions"] = (200, "application/json", json.dumps([[]] * 100).encode())

    assert call(url, lambda client: client.resolve_versions(dids)) == [[]] * 200
    assert [json.loads(request["body"])["dids"] for request in seen] == [dids[:100], dids[100:]]


def test_each_distinct_did_is_asked_for_once_across_batches(server):
    url, seen, replies = server
    distinct = [f"did:cid:d{i}" for i in range(150)]
    dids = distinct + [distinct[0], distinct[120], distinct[0], distinct[5]]
    replies["/api/v1/dids/versions"] = lambda body: (
        200,
        "application/json",
        json.dumps([[{"didDocument": {"id": did}}] for did in json.loads(body)["dids"]]).encode(),
    )

    result = call(url, lambda client: client.resolve_versions(dids))

    assert [json.loads(request["body"])["dids"] for request in seen] == [distinct[:100], distinct[100:]]
    assert result == [[{"didDocument": {"id": did}}] for did in dids]


def test_an_empty_list_sends_nothing(server):
    url, seen, _ = server

    assert call(url, lambda client: client.resolve_versions([])) == []
    assert seen == []


@pytest.mark.parametrize("status, kind, body, expected", [
    (200, "application/json", b'{"state":"published"}', {"state": "published"}),
    (404, "application/json", b'{"error":"Not found","reason":"no-publication"}', {"error": "Not found", "reason": "no-publication"}),
    (501, "application/json", b'{"error":"Not implemented"}', {"error": "Not implemented"}),
    (404, "text/html", b"<pre>Cannot GET</pre>", "<pre>Cannot GET</pre>"),
    (502, "text/plain", b"", ""),
])
def test_the_indexer_is_read_beside_the_nodes_api_and_every_status_is_answered(server, status, kind, body, expected):
    url, seen, replies = server
    path = "/memeplex/api/v1/publications/did:cid:x%2F..%2F..%2Fipfs"
    replies[path] = (status, kind, body)

    assert call(url, lambda client: client.get_memeplex_publication("did:cid:x/../../ipfs")) == {"status": status, "body": expected}
    assert [request["path"] for request in seen] == [path]


def test_a_node_that_does_not_answer_is_unavailable():
    closed = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
    gone = f"http://127.0.0.1:{closed.server_address[1]}"
    closed.server_close()

    with pytest.raises(GatekeeperUnavailableError):
        call(gone, lambda client: client.get_memeplex_publication("did:cid:a"))
