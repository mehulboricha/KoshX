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
    database_url: str = Field(
        default="sqlite+aiosqlite:///./data/koshx.db",
        validation_alias=AliasChoices("KOSHX_DATABASE_URL", "DATABASE_URL"),
    )
    timezone: str = "Asia/Kolkata"
    data_dir: Path = Path("./data")
    backup_dir: Path = Path("./data/backups")
    cors_origins: list[str] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]
    enable_scheduler: bool = True
    default_admin_email: str = "admin@mehulboricha.com"
    default_admin_password: str = "admin@123"
    sync_cooldown_minutes: int = 30
    login_rate_limit_max_attempts: int = 5
    login_rate_limit_window_seconds: int = 900


settings = Settings()
