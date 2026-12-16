from __future__ import annotations

from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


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
    backup_dir: Path = Path("./data/config/backups")
    database_url: str = Field(
        default="sqlite+aiosqlite:///./data/config/koshx.db",
        validation_alias=AliasChoices("KOSHX_DATABASE_URL", "DATABASE_URL"),
    )
    cache_database_url: str = Field(
        default="sqlite+aiosqlite:///./data/cache/koshx_cache.db",
        validation_alias=AliasChoices("KOSHX_CACHE_DATABASE_URL", "CACHE_DATABASE_URL"),
    )
    timezone: str = "Asia/Kolkata"
    cors_origins: list[str] = [
        "http://localhost:8001",
        "http://127.0.0.1:8001",
    ]
    enable_scheduler: bool = True
    default_admin_email: str = "admin@mehulboricha.com"
    default_admin_password: str = "admin@123"
    sync_cooldown_minutes: int = 30
    login_rate_limit_max_attempts: int = 5
    login_rate_limit_window_seconds: int = 900


settings = Settings()
