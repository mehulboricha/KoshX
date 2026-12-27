# Security Policy

KoshX is a self-hosted financial, tax, and family records application. Security and privacy are top priorities.

## Supported Versions

| Version / Branch | Supported |
| :--- | :--- |
| `main` / `:latest` | Yes |

## Reporting a Vulnerability

If you discover a security vulnerability (such as authentication bypass, session/cookie handling flaws, SQL injection, cross-user data leakage, or XSS):

1. **Please do NOT open a public GitHub issue** with exploit details.
2. Report it privately using GitHub's **Security Advisories** (*Security → Advisories → Report a vulnerability*) on this repository.
3. Include a clear description, reproduction steps, and potential impact.

We will acknowledge reports promptly and work on a fix before public disclosure.

## Hardening Recommendations for Self-Hosters

- Change the default bootstrap admin password immediately after first login.
- Enable **Google Authenticator (TOTP 2FA)** and the **30-minute per-device PIN Lock** under **Settings**.
- Run KoshX behind a TLS-terminating reverse proxy (Caddy, Nginx, or Tailscale HTTPS) when accessing outside your local LAN — KoshX automatically enables `Secure` session cookies when `X-Forwarded-Proto: https` is present.
- Keep `./data/config` backed up securely; it contains your accounts, holdings, and tax records.
