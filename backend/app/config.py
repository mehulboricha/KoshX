from __future__ import annotations

import json
import re
from pathlib import Path

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _format_origin(scheme: str, host: str, port: int) -> str:
    h = host.strip()
    if ":" in h and not h.startswith("["):
        h = f"[{h}]"
    if (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        return f"{scheme}://{h}"
    return f"{scheme}://{h}:{port}"


def expand_cors_origins(
    raw: str | list[str],
    *,
    http_port: int = 8001,
    https_port: int = 8002,
) -> list[str]:
    """Expand bare hostnames/IPs into http/https origins while preserving explicit URLs."""
    tokens: list[str] = []
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, list):
                    tokens = [str(x).strip() for x in parsed if str(x).strip()]
            except Exception:
                tokens = []
        if not tokens and stripped:
            tokens = [p.strip() for p in re.split(r"[,\s]+", stripped) if p.strip()]
    elif isinstance(raw, list):
        tokens = [str(x).strip() for x in raw if str(x).strip()]

    origins: list[str] = []
    seen: set[str] = set()

    def _add(origin: str) -> None:
        if origin and origin not in seen:
            origins.append(origin)
            seen.add(origin)

    # Always include localhost and 127.0.0.1 for local access
    for base_host in ("localhost", "127.0.0.1"):
        _add(_format_origin("http", base_host, http_port))
        _add(_format_origin("https", base_host, https_port))

    for tok in tokens:
        if tok.startswith(("http://", "https://")):
            _add(tok.rstrip("/"))
        else:
            host = tok.rstrip("/")
            _add(_format_origin("http", host, http_port))
            _add(_format_origin("https", host, https_port))

    return origins


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="KOSHX_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "KoshX"
    app_version: str = "0.1.0"
    config_dir: Path = Path("./data/config")
    cache_dir: Path = Path("./data/cache")
    data_dir: Path = Path("./data/config")
    backup_dir: Path = Path("./data/cache/backups")
    database_url: str = Field(
        default="sqlite+aiosqlite:///./data/config/koshx.db",
        validation_alias=AliasChoices("KOSHX_DATABASE_URL", "DATABASE_URL"),
    )
    cache_database_url: str = Field(
        default="sqlite+aiosqlite:///./data/cache/koshx_cache.db",
        validation_alias=AliasChoices("KOSHX_CACHE_DATABASE_URL", "CACHE_DATABASE_URL"),
    )
    timezone: str = "Asia/Kolkata"
    http_port: int = 8001
    https_port: int = 8002
    memory_profile: str = Field(
        default="auto",
        validation_alias=AliasChoices("KOSHX_MEMORY_PROFILE", "MEMORY_PROFILE"),
    )
    cors_origins: str | list[str] = "localhost,127.0.0.1"
    enable_scheduler: bool = True
    sync_cooldown_minutes: int = 30
    login_rate_limit_max_attempts: int = 5
    login_rate_limit_window_seconds: int = 900

    @model_validator(mode="after")
    def _expand_cors(self) -> Settings:
        self.cors_origins = expand_cors_origins(
            self.cors_origins,
            http_port=self.http_port,
            https_port=self.https_port,
        )
        return self


settings = Settings()
