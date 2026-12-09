"""Shared RSA fixtures; 3072-bit generation takes a second or two, so do it once per session."""

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey


@pytest.fixture(scope="session")
def private_key() -> RSAPrivateKey:
    """Recipient key pair used by most tests."""
    return rsa.generate_private_key(public_exponent=65537, key_size=3072)


@pytest.fixture(scope="session")
def other_private_key() -> RSAPrivateKey:
    """A second, unrelated key pair for the wrong-key cases."""
    return rsa.generate_private_key(public_exponent=65537, key_size=3072)


def private_pem(key: RSAPrivateKey) -> bytes:
    """Serialise a private key as unencrypted PKCS#8 PEM (what ``openssl genpkey`` writes)."""
    return key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )


def public_pem(key: RSAPrivateKey) -> bytes:
    """Serialise the public half as SubjectPublicKeyInfo PEM."""
    return key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
