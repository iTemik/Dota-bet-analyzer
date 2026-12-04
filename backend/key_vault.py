"""Encryption of users' OpenDota API keys stored in predictions.sqlite.

Keys are encrypted with Fernet (AES + HMAC) under a key derived from SECRET_KEY, so a copied database file alone does
not reveal them. Changing SECRET_KEY makes stored keys unreadable: users then enter their key again. Keys are never
logged and never sent back to the browser, only a hint with their last 4 characters.
"""

import base64
import hashlib
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

from backend.config import Config
from backend.logging_config import setup_logging

logger = setup_logging(__name__)

HINT_CHARS = 4  # characters of a key shown back to its owner


def _fernet() -> Fernet:
    """Fernet cipher with a key derived from SECRET_KEY (read from env in every process: Flask and Celery)."""
    digest = hashlib.sha256(f"d2ba-opendota-key:{Config.SECRET_KEY}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(key: str) -> str:
    """Encrypt an API key for storage.

    Args:
        key: The plain API key

    Returns:
        Encrypted token (ASCII)
    """
    return _fernet().encrypt(key.encode()).decode()


def decrypt(token: str) -> Optional[str]:
    """Decrypt a stored API key.

    Args:
        token: Value from encrypt

    Returns:
        The plain key, or None when it cannot be decrypted (e.g. SECRET_KEY changed)
    """
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        logger.warning("A stored OpenDota key cannot be decrypted (was SECRET_KEY changed?)")
        return None


def hint(key: str) -> str:
    """What the owner sees of their key: its last characters."""
    return f"…{key[-HINT_CHARS:]}"
