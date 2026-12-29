"""NIP-44 v2 with the two-byte length prefix (1 to 65535 UTF-8 bytes)."""

import base64
import hmac
import os
import re

from coincurve import PublicKey
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms
from cryptography.hazmat.primitives.kdf.hkdf import HKDFExpand

from .errors import KeymasterError


def conversation_key(secret: bytes, peer: str) -> bytes:
    if not isinstance(peer, str) or not re.fullmatch("[0-9a-f]{64}", peer):
        raise KeymasterError("Invalid parameter: peer")
    try:
        # coincurve's ecdh() hashes the point. NIP-44 needs the raw x coordinate.
        shared = PublicKey(bytes.fromhex("02" + peer)).multiply(secret).format()[1:]
    except ValueError:
        raise KeymasterError("Invalid parameter: peer") from None
    return hmac.digest(b"nip44-v2", shared, "sha256")


def _padded_length(length: int) -> int:
    chunk = max(32, (1 << (length - 1).bit_length()) // 8)
    return ((length + chunk - 1) // chunk) * chunk


def _message_keys(key: bytes, nonce: bytes) -> tuple[Cipher, bytes]:
    material = HKDFExpand(algorithm=hashes.SHA256(), length=76, info=nonce).derive(key)
    # First block counter zero, followed by the 12-byte NIP-44 nonce.
    cipher = Cipher(algorithms.ChaCha20(material[:32], bytes(4) + material[32:44]), mode=None)
    return cipher, material[44:]


def encrypt(key: bytes, plaintext: str, nonce: bytes | None = None) -> str:
    if not isinstance(plaintext, str) or not 1 <= len(plaintext) <= 65535:
        raise KeymasterError("Invalid parameter: plaintext")
    try:
        text = plaintext.encode()
    except UnicodeEncodeError:
        raise KeymasterError("Invalid parameter: plaintext") from None
    if len(text) > 65535:
        raise KeymasterError("Invalid parameter: plaintext")
    if nonce is None:
        nonce = os.urandom(32)
    padded = len(text).to_bytes(2, "big") + text.ljust(_padded_length(len(text)), b"\0")
    cipher, mac = _message_keys(key, nonce)
    body = nonce + cipher.encryptor().update(padded)
    return base64.b64encode(b"\x02" + body + hmac.digest(mac, body, "sha256")).decode()


def decrypt(key: bytes, ciphertext: str) -> str:
    if not isinstance(ciphertext, str) or not 132 <= len(ciphertext) <= 87472:
        raise KeymasterError("Invalid parameter: ciphertext")
    try:
        payload = base64.b64decode(ciphertext, validate=True)
    except ValueError:
        raise KeymasterError("Invalid parameter: ciphertext") from None
    if len(payload) < 99 or payload[0] != 2 or base64.b64encode(payload).decode() != ciphertext:
        raise KeymasterError("Invalid parameter: ciphertext")
    cipher, mac = _message_keys(key, payload[1:33])
    if not hmac.compare_digest(hmac.digest(mac, payload[1:-32], "sha256"), payload[-32:]):
        raise KeymasterError("Invalid parameter: ciphertext")
    padded = cipher.decryptor().update(payload[33:-32])
    length = int.from_bytes(padded[:2], "big")
    if not length or len(padded) != 2 + _padded_length(length):
        raise KeymasterError("Invalid parameter: ciphertext")
    try:
        return padded[2:2 + length].decode()
    except UnicodeDecodeError:
        raise KeymasterError("Invalid parameter: ciphertext") from None
