from __future__ import annotations

from base64 import b64decode, b64encode, urlsafe_b64decode, urlsafe_b64encode
import hashlib
import json
import logging
import os
import re
from typing import Any

from bip_utils import Bip32Slip10Ed25519, Bech32Decoder, Bech32Encoder, Bip32Secp256k1, Bip39SeedGenerator
from coincurve import PrivateKey, PublicKeyXOnly
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from mnemonic import Mnemonic
import rfc8785


# The fewest PBKDF2 iterations a wallet is encrypted with. The TypeScript
# Keymaster uses the same value (MIN_ITERATIONS in @didcid/cipher/passphrase).
MIN_ITERATIONS = 100_000
IV_LEN = 12
SALT_LEN = 16
TAG_LEN = 16


def b64(data: bytes) -> str:
    return b64encode(data).decode("ascii")


def ub64(value: str) -> bytes:
    return b64decode(value.encode("ascii"))


def b64url(data: bytes) -> str:
    return urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def ub64url(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return urlsafe_b64decode((value + padding).encode("ascii"))


_warned_below_minimum = False


def _configured_iterations() -> int | None:
    """PBKDF2_ITERATIONS as configured, or None when it is unset or not a positive integer."""
    raw = os.environ.get("PBKDF2_ITERATIONS")
    if not raw:
        return None
    match = re.match(r"\s*[+-]?[0-9]+", raw)
    if not match:
        return None
    try:
        parsed = int(match.group(0))
    except ValueError:
        # Python's \s also matches separators that JavaScript's parseInt does not skip.
        return None
    return parsed if parsed > 0 else None


def encryption_iterations() -> int:
    """The iteration count used to encrypt.

    PBKDF2_ITERATIONS can raise it above MIN_ITERATIONS; a lower value is used
    only when NODE_ENV is "test", so that test suites can encrypt wallets quickly.
    """
    global _warned_below_minimum
    configured = _configured_iterations()
    if configured is None:
        return MIN_ITERATIONS
    if configured >= MIN_ITERATIONS or os.environ.get("NODE_ENV") == "test":
        return configured
    if not _warned_below_minimum:
        _warned_below_minimum = True
        logging.getLogger(__name__).warning(
            "PBKDF2_ITERATIONS=%d is below the minimum of %d; encrypting with %d",
            configured,
            MIN_ITERATIONS,
            MIN_ITERATIONS,
        )
    return MIN_ITERATIONS


def decryption_iterations() -> list[int]:
    """The iteration counts tried, in order, to decrypt.

    The count is not stored with the ciphertext, so a wallet encrypted with the
    configured count before the minimum applied is still read with that count.
    """
    counts = [encryption_iterations()]
    configured = _configured_iterations()
    if configured is not None and configured not in counts:
        counts.append(configured)
    return counts


def generate_mnemonic() -> str:
    return Mnemonic("english").generate(strength=128)


def hd_root_from_mnemonic(mnemonic: str) -> Bip32Secp256k1:
    seed = Bip39SeedGenerator(mnemonic).Generate()
    return Bip32Secp256k1.FromSeed(seed)


def derive_private_key_bytes(root: Bip32Secp256k1, path: str) -> bytes:
    return root.DerivePath(path).PrivateKey().Raw().ToBytes()


def bip39_seed_from_mnemonic(mnemonic: str) -> bytes:
    """The BIP39 seed both curves derive from."""
    return Bip39SeedGenerator(mnemonic).Generate()


def slip10_ed25519_bytes(seed: bytes, path: str) -> bytes:
    """SLIP-0010 Ed25519 derivation, hardened only.

    BIP32 covers secp256k1 alone; SLIP-0010 seeds each curve's master node with
    a different HMAC key, so an Ed25519 key derived here can never collide with
    a secp256k1 one from the same mnemonic.
    """
    return Bip32Slip10Ed25519.FromSeed(seed).DerivePath(path).PrivateKey().Raw().ToBytes()


def private_key_to_jwk_pair(private_key_bytes: bytes) -> dict[str, dict[str, str]]:
    private_key = ec.derive_private_key(int.from_bytes(private_key_bytes, "big"), ec.SECP256K1())
    public_numbers = private_key.public_key().public_numbers()
    x = public_numbers.x.to_bytes(32, "big")
    y = public_numbers.y.to_bytes(32, "big")
    public_jwk = {
        "kty": "EC",
        "crv": "secp256k1",
        "x": b64url(x),
        "y": b64url(y),
    }
    private_jwk = {**public_jwk, "d": b64url(private_key_bytes)}
    return {"publicJwk": public_jwk, "privateJwk": private_jwk}


def generate_jwk_pair() -> dict[str, dict[str, str]]:
    private_key = ec.generate_private_key(ec.SECP256K1())
    private_value = private_key.private_numbers().private_value.to_bytes(32, "big")
    return private_key_to_jwk_pair(private_value)


def jwk_to_public_key(jwk: dict[str, str]) -> ec.EllipticCurvePublicKey:
    public_numbers = ec.EllipticCurvePublicNumbers(
        int.from_bytes(ub64url(jwk["x"]), "big"),
        int.from_bytes(ub64url(jwk["y"]), "big"),
        ec.SECP256K1(),
    )
    return public_numbers.public_key()


def jwk_to_private_key(jwk: dict[str, str]) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(ub64url(jwk["d"]), "big"), ec.SECP256K1())


def convert_jwk_to_compressed_bytes(jwk: dict[str, str]) -> bytes:
    x_bytes = ub64url(jwk["x"])
    y_bytes = ub64url(jwk["y"])
    prefix = b"\x02" if y_bytes[-1] % 2 == 0 else b"\x03"
    return prefix + x_bytes


def canonicalize_json(value: Any) -> bytes:
    canonical = rfc8785.dumps(value)
    if isinstance(canonical, bytes):
        return canonical
    return canonical.encode("utf-8")


def hash_message(message: str | bytes) -> str:
    data = message.encode("utf-8") if isinstance(message, str) else message
    return hashlib.sha256(data).hexdigest()


def hash_json(value: Any) -> str:
    return hash_message(canonicalize_json(value))


def sign_hash(msg_hash: str, private_jwk: dict[str, str]) -> str:
    private_key = jwk_to_private_key(private_jwk)
    der = private_key.sign(bytes.fromhex(msg_hash), ec.ECDSA(utils.Prehashed(hashes.SHA256())))
    r, s = utils.decode_dss_signature(der)
    # Normalize to low-S form to match @noble/secp256k1 (which verifies with lowS: true by default).
    # secp256k1 curve order n.
    n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
    if s > n // 2:
        s = n - s
    return (r.to_bytes(32, "big") + s.to_bytes(32, "big")).hex()


_SECP256K1_ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
_COMPACT_SIG = re.compile(r"[0-9a-fA-F]{128}")


def verify_sig(msg_hash: str, sig_hex: str, public_jwk: dict[str, str]) -> bool:
    # Follows @noble/secp256k1: Signature.fromCompact raises for anything other
    # than 64 bytes of hex with r and s in [1, n), and verify returns False for
    # a high-S signature, since (r, n - s) is a second signature over the same
    # message.
    if not isinstance(sig_hex, str) or not _COMPACT_SIG.fullmatch(sig_hex):
        raise ValueError("signature must be 64 bytes of hex")
    raw = bytes.fromhex(sig_hex)
    r = int.from_bytes(raw[:32], "big")
    s = int.from_bytes(raw[32:], "big")
    if not (0 < r < _SECP256K1_ORDER and 0 < s < _SECP256K1_ORDER):
        raise ValueError("signature r and s must be in [1, n)")
    if s > _SECP256K1_ORDER >> 1:
        return False
    der = utils.encode_dss_signature(r, s)
    public_key = jwk_to_public_key(public_jwk)
    try:
        public_key.verify(der, bytes.fromhex(msg_hash), ec.ECDSA(utils.Prehashed(hashes.SHA256())))
        return True
    except Exception:
        return False


def jwk_to_nostr(public_jwk: dict[str, str]) -> dict[str, str]:
    pubkey_bytes = ub64url(public_jwk["x"])
    return {
        "npub": Bech32Encoder.Encode("npub", pubkey_bytes),
        "pubkey": pubkey_bytes.hex(),
    }


def jwk_to_nsec(private_jwk: dict[str, str]) -> str:
    return Bech32Encoder.Encode("nsec", ub64url(private_jwk["d"]))


def nsec_to_jwk(nsec: str) -> dict[str, dict[str, str]]:
    return private_key_to_jwk_pair(Bech32Decoder.Decode("nsec", nsec))


def sign_schnorr(msg_hash: str, private_jwk: dict[str, str]) -> str:
    secret = ub64url(private_jwk["d"])
    return PrivateKey(secret).sign_schnorr(bytes.fromhex(msg_hash), aux_randomness=b"").hex()


def verify_schnorr(msg_hash: str, sig_hex: str, pubkey_hex: str) -> bool:
    try:
        pubkey = PublicKeyXOnly(bytes.fromhex(pubkey_hex))
        return pubkey.verify(bytes.fromhex(sig_hex), bytes.fromhex(msg_hash))
    except Exception:
        return False


def encrypt_with_passphrase(plaintext: str, password: str) -> dict[str, str]:
    salt = os.urandom(SALT_LEN)
    iv = os.urandom(IV_LEN)
    key = hashlib.pbkdf2_hmac("sha512", password.encode("utf-8"), salt, encryption_iterations(), dklen=32)
    data = AESGCM(key).encrypt(iv, plaintext.encode("utf-8"), None)
    return {"salt": b64(salt), "iv": b64(iv), "data": b64(data)}


def decrypt_with_passphrase(blob: dict[str, str], password: str) -> str:
    salt = ub64(blob["salt"])
    iv = ub64(blob["iv"])
    data = ub64(blob["data"])
    *earlier, last = decryption_iterations()
    for count in earlier:
        key = hashlib.pbkdf2_hmac("sha512", password.encode("utf-8"), salt, count, dklen=32)
        try:
            return AESGCM(key).decrypt(iv, data, None).decode("utf-8")
        except InvalidTag:
            pass
    key = hashlib.pbkdf2_hmac("sha512", password.encode("utf-8"), salt, last, dklen=32)
    return AESGCM(key).decrypt(iv, data, None).decode("utf-8")


def concat_kdf(shared_secret: bytes, key_bit_length: int, algorithm_id: str, apu: bytes = b"", apv: bytes = b"") -> bytes:
    alg_id_bytes = algorithm_id.encode("utf-8")
    other_info = b"".join(
        [
            len(alg_id_bytes).to_bytes(4, "big"), alg_id_bytes,
            len(apu).to_bytes(4, "big"), apu,
            len(apv).to_bytes(4, "big"), apv,
            key_bit_length.to_bytes(4, "big"),
        ]
    )

    reps = (key_bit_length + 255) // 256
    result = bytearray()
    for counter in range(1, reps + 1):
        digest = hashlib.sha256(counter.to_bytes(4, "big") + shared_secret + other_info).digest()
        result.extend(digest)
    return bytes(result[: key_bit_length // 8])


def build_jwe_compact(recipient_pub_jwk: dict[str, str], plaintext: bytes) -> str:
    ephemeral_private = ec.generate_private_key(ec.SECP256K1())
    epk_numbers = ephemeral_private.public_key().public_numbers()
    header = {
        "alg": "ECDH-ES",
        "enc": "A256GCM",
        "epk": {
            "kty": "EC",
            "crv": "secp256k1",
            "x": b64url(epk_numbers.x.to_bytes(32, "big")),
            "y": b64url(epk_numbers.y.to_bytes(32, "big")),
        },
    }
    header_b64 = b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    shared_secret = ephemeral_private.exchange(ec.ECDH(), jwk_to_public_key(recipient_pub_jwk))
    cek = concat_kdf(shared_secret, 256, "A256GCM")
    iv = os.urandom(IV_LEN)
    encrypted = AESGCM(cek).encrypt(iv, plaintext, header_b64.encode("ascii"))
    ciphertext = encrypted[:-TAG_LEN]
    tag = encrypted[-TAG_LEN:]
    return ".".join([header_b64, "", b64url(iv), b64url(ciphertext), b64url(tag)])


def parse_jwe_compact(recipient_priv_jwk: dict[str, str], jwe_compact: str) -> bytes:
    parts = jwe_compact.split(".")
    if len(parts) != 5:
        raise ValueError("Invalid JWE Compact: expected 5 segments")
    header_b64, _, iv_b64, ciphertext_b64, tag_b64 = parts
    header = json.loads(ub64url(header_b64).decode("utf-8"))
    if header.get("alg") != "ECDH-ES":
        raise ValueError(f"Unsupported JWE alg: {header.get('alg')}")
    if header.get("enc") != "A256GCM":
        raise ValueError(f"Unsupported JWE enc: {header.get('enc')}")
    epk = header["epk"]
    shared_secret = jwk_to_private_key(recipient_priv_jwk).exchange(ec.ECDH(), jwk_to_public_key(epk))
    cek = concat_kdf(shared_secret, 256, "A256GCM")
    iv = ub64url(iv_b64)
    ciphertext = ub64url(ciphertext_b64)
    tag = ub64url(tag_b64)
    return AESGCM(cek).decrypt(iv, ciphertext + tag, header_b64.encode("ascii"))


def is_jwe_compact(ciphertext: str) -> bool:
    return ciphertext.startswith("eyJ") and ciphertext.count(".") == 4


def encrypt_message(recipient_pub_jwk: dict[str, str], message: str) -> str:
    return build_jwe_compact(recipient_pub_jwk, message.encode("utf-8"))


def decrypt_message(recipient_priv_jwk: dict[str, str], ciphertext: str) -> str:
    return parse_jwe_compact(recipient_priv_jwk, ciphertext).decode("utf-8")


def encrypt_bytes(recipient_pub_jwk: dict[str, str], payload: bytes) -> str:
    return build_jwe_compact(recipient_pub_jwk, payload)


def decrypt_bytes(recipient_priv_jwk: dict[str, str], ciphertext: str) -> bytes:
    return parse_jwe_compact(recipient_priv_jwk, ciphertext)