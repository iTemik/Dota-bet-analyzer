import os
from datetime import timedelta


class Config:
    # Signs the session cookie that keeps a user signed in: set a long random value on a server ("dev" is local only)
    SECRET_KEY = os.getenv("SECRET_KEY", "dev")
    # Address the browser opens the app at (Vite in development); Steam sign-in returns there
    PUBLIC_URL = os.getenv("PUBLIC_URL", "http://localhost:5173").rstrip("/")
    # Steam account (SteamID64) that takes the predictions saved before users existed; unset = they stay shared
    OWNER_STEAM_ID = os.getenv("OWNER_STEAM_ID") or None
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = PUBLIC_URL.startswith("https://")
    PERMANENT_SESSION_LIFETIME = timedelta(days=365)
    REDIS_HOST = os.getenv("REDIS_HOST", "localhost")
    REDIS_PORT = int(os.getenv("REDIS_PORT", "6379"))
    # Celery broker and results use Redis db 0 (the app cache uses db 1)
    CELERY_BROKER_URL = os.getenv("CELERY_BROKER_URL", f"redis://{REDIS_HOST}:{REDIS_PORT}/0")
    CELERY_RESULT_BACKEND = os.getenv("CELERY_RESULT_BACKEND", f"redis://{REDIS_HOST}:{REDIS_PORT}/0")
    # OpenDota limit shared by all processes: at most RATE_LIMIT requests in any RATE_WINDOW seconds (bursts allowed
    # until the window is full), and requests per UTC day before background cache syncs stop (0 = no budget).
    # The free tier allows about 60 requests per minute.
    OPENDOTA_RATE_LIMIT = int(os.getenv("OPENDOTA_RATE_LIMIT", "50"))
    OPENDOTA_RATE_WINDOW = float(os.getenv("OPENDOTA_RATE_WINDOW", "60"))
    OPENDOTA_DAILY_LIMIT = int(os.getenv("OPENDOTA_DAILY_LIMIT", "1800"))
    # Paid OpenDota API key of the site: user requests use it once the free daily budget is used up (unset = none)
    OPENDOTA_API_KEY = os.getenv("OPENDOTA_API_KEY") or None
    # Liquipedia API terms: at most one parse request per 30 seconds
    LIQUIPEDIA_RATE_WINDOW = float(os.getenv("LIQUIPEDIA_RATE_WINDOW", "30"))
    # Contact (e.g. an email) of whoever runs this copy of the app, sent in the Liquipedia User-Agent as their terms ask
    LIQUIPEDIA_CONTACT = os.getenv("LIQUIPEDIA_CONTACT", "").strip()
