"""Two-tier local PKI generator (Root CA + 825-day Server Leaf) for KoshX HTTPS."""

from __future__ import annotations

import ipaddress
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from app.config import settings

ROOT_CA_CERT_NAME = "koshx-root-ca.crt"
ROOT_CA_KEY_NAME = "koshx-root-ca.key"
SERVER_CERT_NAME = "server.crt"
SERVER_KEY_NAME = "server.key"
HTTPS_ONLY_FLAG_NAME = "https-only.flag"

_DEFAULT_SANS = ("localhost", "127.0.0.1", "::1", "backend")
_DNS_RE = re.compile(r"^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$")


def get_certs_dir(certs_path: Path | None = None) -> Path:
    path = certs_path or (Path(settings.config_dir) / "certs")
    path.mkdir(parents=True, exist_ok=True)
    return path


def _normalize_host_token(token: str) -> str | None:
    raw = token.strip()
    if not raw:
        return None
    if "://" in raw:
        parsed = urlparse(raw)
        host = parsed.hostname or ""
    else:
        # Strip path if user entered host:port/path without scheme
        host_part = raw.split("/", 1)[0].strip()
        if host_part.startswith("[") and "]" in host_part:
            host = host_part[1 : host_part.index("]")]
        elif host_part.count(":") == 1:
            host = host_part.split(":", 1)[0]
        else:
            host = host_part
    host = host.strip().lower().rstrip(".")
    if not host:
        return None
    try:
        ip = ipaddress.ip_address(host)
        return str(ip)
    except ValueError:
        pass
    if len(host) <= 253 and _DNS_RE.match(host):
        return host
    return None


def parse_san_entries(urls_input: str = "") -> list[str]:
    """Parse comma/newline-separated URLs, hostnames, or IPs into clean SAN strings."""
    ordered: list[str] = list(_DEFAULT_SANS)
    seen = set(ordered)
    for part in re.split(r"[,\n\r]+", urls_input or ""):
        norm = _normalize_host_token(part)
        if norm and norm not in seen:
            ordered.append(norm)
            seen.add(norm)
    return ordered


def _build_san_extension(entries: list[str]) -> x509.SubjectAlternativeName:
    names: list[x509.GeneralName] = []
    for entry in entries:
        try:
            names.append(x509.IPAddress(ipaddress.ip_address(entry)))
        except ValueError:
            names.append(x509.DNSName(entry))
    return x509.SubjectAlternativeName(names)


def ensure_root_ca(certs_path: Path | None = None) -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey]:
    cdir = get_certs_dir(certs_path)
    ca_cert_file = cdir / ROOT_CA_CERT_NAME
    ca_key_file = cdir / ROOT_CA_KEY_NAME

    if ca_cert_file.exists() and ca_key_file.exists():
        try:
            cert = x509.load_pem_x509_certificate(ca_cert_file.read_bytes())
            key = serialization.load_pem_private_key(ca_key_file.read_bytes(), password=None)
            if isinstance(key, ec.EllipticCurvePrivateKey):
                return cert, key
        except Exception:
            pass

    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(UTC) - timedelta(minutes=5)
    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "KoshX"),
            x509.NameAttribute(NameOID.COMMON_NAME, "KoshX Local Root CA"),
        ]
    )
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )

    ca_key_file.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    ca_key_file.chmod(0o600)
    ca_cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    ca_cert_file.chmod(0o644)
    return cert, key


def generate_server_cert(urls_input: str = "", certs_path: Path | None = None) -> dict[str, Any]:
    """Generate/re-sign the 825-day Server Leaf cert with the given comma-separated URLs/IPs."""
    cdir = get_certs_dir(certs_path)
    ca_cert, ca_key = ensure_root_ca(cdir)
    san_entries = parse_san_entries(urls_input)

    leaf_key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(UTC) - timedelta(minutes=5)
    primary_cn = next((s for s in san_entries if s not in _DEFAULT_SANS), "localhost")
    subject = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "KoshX"),
            x509.NameAttribute(NameOID.COMMON_NAME, primary_cn),
        ]
    )
    leaf_cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(ca_cert.subject)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        # Strictly <= 825 days for Apple iOS/macOS TLS compliance
        .not_valid_after(now + timedelta(days=825))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(_build_san_extension(san_entries), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(leaf_key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_cert.public_key()),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )

    server_key_file = cdir / SERVER_KEY_NAME
    server_cert_file = cdir / SERVER_CERT_NAME
    server_key_file.write_bytes(
        leaf_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    server_key_file.chmod(0o600)
    server_cert_file.write_bytes(leaf_cert.public_bytes(serialization.Encoding.PEM))
    server_cert_file.chmod(0o644)

    return get_tls_status(cdir)


def ensure_default_certs(certs_path: Path | None = None) -> dict[str, Any]:
    """Ensure both Root CA and Server Leaf certs exist (used at container boot)."""
    cdir = get_certs_dir(certs_path)
    if (
        (cdir / ROOT_CA_CERT_NAME).exists()
        and (cdir / ROOT_CA_KEY_NAME).exists()
        and (cdir / SERVER_CERT_NAME).exists()
        and (cdir / SERVER_KEY_NAME).exists()
    ):
        return get_tls_status(cdir)
    return generate_server_cert("", certs_path=cdir)


def sync_https_only_flag(enabled: bool, certs_path: Path | None = None) -> None:
    cdir = get_certs_dir(certs_path)
    flag_file = cdir / HTTPS_ONLY_FLAG_NAME
    if enabled:
        flag_file.write_text("1\n", encoding="utf-8")
    elif flag_file.exists():
        flag_file.unlink()


def get_tls_status(certs_path: Path | None = None) -> dict[str, Any]:
    cdir = get_certs_dir(certs_path)
    ca_cert_file = cdir / ROOT_CA_CERT_NAME
    server_cert_file = cdir / SERVER_CERT_NAME
    server_key_file = cdir / SERVER_KEY_NAME
    flag_file = cdir / HTTPS_ONLY_FLAG_NAME

    configured = ca_cert_file.exists() and server_cert_file.exists() and server_key_file.exists()
    sans: list[str] = []
    leaf_expires_at: str | None = None
    ca_expires_at: str | None = None
    ca_fingerprint_sha256: str | None = None

    if ca_cert_file.exists():
        try:
            ca_cert = x509.load_pem_x509_certificate(ca_cert_file.read_bytes())
            ca_expires_at = ca_cert.not_valid_after_utc.isoformat()
            fp = ca_cert.fingerprint(hashes.SHA256()).hex().upper()
            ca_fingerprint_sha256 = ":".join(fp[i : i + 2] for i in range(0, len(fp), 2))
        except Exception:
            configured = False

    if server_cert_file.exists():
        try:
            leaf_cert = x509.load_pem_x509_certificate(server_cert_file.read_bytes())
            leaf_expires_at = leaf_cert.not_valid_after_utc.isoformat()
            san_ext = leaf_cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
            sans = [str(v) for v in san_ext.get_values_for_type(x509.DNSName)] + [
                str(v) for v in san_ext.get_values_for_type(x509.IPAddress)
            ]
        except Exception:
            configured = False

    return {
        "configured": configured,
        "https_only": flag_file.exists(),
        "sans": sans,
        "leaf_expires_at": leaf_expires_at,
        "ca_expires_at": ca_expires_at,
        "ca_fingerprint_sha256": ca_fingerprint_sha256,
    }


if __name__ == "__main__":
    if "--ensure-default" in sys.argv:
        status = ensure_default_certs()
        print(f"KoshX TLS certs ready: sans={status['sans']}")
