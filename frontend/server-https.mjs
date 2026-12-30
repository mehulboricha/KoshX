import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { spawn } from "node:child_process";

const HTTP_PORT = Number(process.env.PORT || 8001);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8002);
const INTERNAL_PORT = Number(process.env.NEXT_INTERNAL_PORT || 8004);
const CERTS_DIR = process.env.KOSHX_CERTS_DIR || "/data/certs";

const CERT_FILE = path.join(CERTS_DIR, "server.crt");
const KEY_FILE = path.join(CERTS_DIR, "server.key");
const FLAG_FILE = path.join(CERTS_DIR, "https-only.flag");

const upstreamAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 64,
  keepAliveMsecs: 30_000,
});

let httpsServer = null;
let certsReady = false;
let lastCertMtime = 0;

function isHttpsOnlyEnabled() {
  if (process.env.KOSHX_HTTPS_ONLY === "false") return false;
  if (process.env.KOSHX_HTTPS_ONLY === "true") return certsReady;
  return certsReady && fs.existsSync(FLAG_FILE);
}

function extractRedirectHost(hostHeader) {
  const raw = String(hostHeader || "localhost").trim();
  if (!raw) return "localhost";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end !== -1 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(":")[0] || "localhost";
}

function proxyToNext(req, res, proto) {
  const headers = {
    ...req.headers,
    "x-forwarded-proto": proto,
    "x-forwarded-host": req.headers.host || "",
  };
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: INTERNAL_PORT,
      path: req.url,
      method: req.method,
      headers,
      agent: upstreamAgent,
    },
    (upRes) => {
      const outHeaders = { ...upRes.headers };
      if (proto === "https" && isHttpsOnlyEnabled()) {
        outHeaders["strict-transport-security"] = "max-age=31536000; includeSubDomains";
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Next.js upstream starting...");
    }
  });
  req.pipe(upstream);
}

function loadOrReloadTls() {
  try {
    if (!fs.existsSync(CERT_FILE) || !fs.existsSync(KEY_FILE)) {
      return;
    }
    const stat = fs.statSync(CERT_FILE);
    if (certsReady && stat.mtimeMs === lastCertMtime) {
      return;
    }
    const cert = fs.readFileSync(CERT_FILE);
    const key = fs.readFileSync(KEY_FILE);
    if (!httpsServer) {
      httpsServer = https.createServer({ key, cert }, (req, res) => {
        proxyToNext(req, res, "https");
      });
      httpsServer.keepAliveTimeout = 65_000;
      httpsServer.headersTimeout = 66_000;
      httpsServer.listen(HTTPS_PORT, "0.0.0.0", () => {
        console.log(`KoshX HTTPS listener ready on https://0.0.0.0:${HTTPS_PORT}`);
      });
      httpsServer.on("error", (err) => {
        console.error("HTTPS server error:", err.message);
      });
    } else {
      httpsServer.setSecureContext({ key, cert });
      console.log("KoshX HTTPS certificate reloaded in memory.");
    }
    certsReady = true;
    lastCertMtime = stat.mtimeMs;
  } catch (err) {
    console.error("Failed to load TLS certificates:", err instanceof Error ? err.message : err);
  }
}

const nextChild = spawn(process.execPath, ["server.js"], {
  env: {
    ...process.env,
    HOSTNAME: "127.0.0.1",
    PORT: String(INTERNAL_PORT),
  },
  stdio: "inherit",
});

nextChild.on("exit", (code) => {
  process.exit(code ?? 1);
});

const httpServer = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  if (isHttpsOnlyEnabled() && urlPath !== "/api/system/https/ca-cert") {
    const host = extractRedirectHost(req.headers.host);
    res.writeHead(302, {
      Location: `https://${host}:${HTTPS_PORT}${req.url || "/"}`,
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }
  proxyToNext(req, res, "http");
});
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;

httpServer.listen(HTTP_PORT, "0.0.0.0", () => {
  console.log(`KoshX HTTP listener ready on http://0.0.0.0:${HTTP_PORT}`);
});

loadOrReloadTls();
const pollTimer = setInterval(loadOrReloadTls, 5000);
try {
  if (fs.existsSync(CERTS_DIR)) {
    fs.watch(CERTS_DIR, () => {
      setTimeout(loadOrReloadTls, 150);
    });
  }
} catch {
  // Fallback polling handles environments without fs.watch support
}

function shutdown(signal) {
  clearInterval(pollTimer);
  try {
    httpServer.close();
  } catch {}
  try {
    httpsServer?.close();
  } catch {}
  nextChild.kill(signal);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
