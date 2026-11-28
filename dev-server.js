/*
 * Echo Chat - local development server
 *
 * Why this exists:
 * The backend does not send CORS headers for normal HTTP requests, so a
 * browser page served from a different origin cannot call /auth/* directly.
 * This tiny dependency-free server serves the frontend and proxies /auth and
 * /socket.io to the backend, which makes every request same-origin.
 *
 * The backend is NOT modified.
 *
 * Run:
 *   node dev-server.js
 *
 * Then open:
 *   http://localhost:5500
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT) || 5500;
const HOST = process.env.HOST || "localhost";

// Matches PORT=2500 in src/Config/dev.env
const BACKEND_HOST = process.env.BACKEND_HOST || "localhost";
const BACKEND_PORT = Number(process.env.BACKEND_PORT) || 2500;

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Only these paths are forwarded to the backend.
const PROXY_PREFIXES = ["/auth", "/socket.io"];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8"
};

function shouldProxy(urlPath) {
  return PROXY_PREFIXES.some(function (prefix) {
    return urlPath === prefix || urlPath.startsWith(prefix + "/");
  });
}

function proxyRequest(req, res) {
  const headers = Object.assign({}, req.headers, {
    host: BACKEND_HOST + ":" + BACKEND_PORT
  });

  const proxy = http.request(
    {
      host: BACKEND_HOST,
      port: BACKEND_PORT,
      method: req.method,
      path: req.url,
      headers: headers
    },
    function (backendRes) {
      res.writeHead(backendRes.statusCode || 502, backendRes.headers);
      backendRes.pipe(res);
    }
  );

  proxy.on("error", function (error) {
    console.error("[proxy] " + req.method + " " + req.url + " failed:", error.message);

    if (res.headersSent) {
      res.destroy();
      return;
    }

    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        message:
          "Cannot reach the backend on http://" +
          BACKEND_HOST +
          ":" +
          BACKEND_PORT +
          ". Is it running?",
        error: error.message
      })
    );
  });

  // Stream the request body (Socket.IO polling sends POST bodies).
  req.pipe(proxy);
}

function resolveStaticPath(urlPath) {
  let decoded;

  try {
    decoded = decodeURIComponent(urlPath);
  } catch (error) {
    return null;
  }

  // Strip the query string and normalize the path.
  const cleanPath = decoded.split("?")[0].split("#")[0];
  const relativePath = path.normalize(cleanPath).replace(/^([/\\])+/, "");
  const filePath = path.join(ROOT, relativePath);

  // Path traversal protection.
  const rootWithSep = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (filePath !== ROOT && !filePath.startsWith(rootWithSep)) {
    return null;
  }

  return filePath;
}

function serveStatic(req, res, urlPath) {
  const filePath = resolveStaticPath(urlPath);

  if (!filePath) {
    sendNotFound(res);
    return;
  }

  fs.stat(filePath, function (statError, stats) {
    if (statError) {
      sendNotFound(res);
      return;
    }

    // Serve index.html for directories.
    if (stats.isDirectory()) {
      const indexPath = path.join(filePath, "index.html");
      fs.stat(indexPath, function (indexError, indexStats) {
        if (indexError || !indexStats.isFile()) {
          sendNotFound(res);
          return;
        }
        sendFile(res, indexPath);
      });
      return;
    }

    if (!stats.isFile()) {
      sendNotFound(res);
      return;
    }

    sendFile(res, filePath);
  });
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[ext] || "application/octet-stream";

  fs.readFile(filePath, function (error, data) {
    if (error) {
      sendNotFound(res);
      return;
    }

    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": data.length,
      // Dev server: always serve the latest files.
      "Cache-Control": "no-store"
    });
    res.end(data);
  });
}

function sendNotFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("404 Not Found");
}

const server = http.createServer(function (req, res) {
  const urlPath = (req.url || "/").split("?")[0];

  if (shouldProxy(urlPath)) {
    proxyRequest(req, res);
    return;
  }

  // "/" -> index.html
  const staticPath = urlPath === "/" ? "/index.html" : urlPath;
  serveStatic(req, res, staticPath);
});

// Socket.IO can try to upgrade to WebSocket. The frontend forces polling,
// but forwarding upgrades keeps the server correct if that changes.
server.on("upgrade", function (req, socket, head) {
  const urlPath = (req.url || "/").split("?")[0];

  if (!shouldProxy(urlPath)) {
    socket.destroy();
    return;
  }

  const headers = Object.assign({}, req.headers, {
    host: BACKEND_HOST + ":" + BACKEND_PORT
  });

  const proxy = http.request({
    host: BACKEND_HOST,
    port: BACKEND_PORT,
    method: req.method,
    path: req.url,
    headers: headers
  });

  proxy.on("upgrade", function (backendRes, backendSocket, backendHead) {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        Object.keys(backendRes.headers)
          .map(function (key) {
            return key + ": " + backendRes.headers[key];
          })
          .join("\r\n") +
        "\r\n\r\n"
    );

    if (backendHead && backendHead.length) socket.write(backendHead);
    if (head && head.length) backendSocket.write(head);

    backendSocket.pipe(socket);
    socket.pipe(backendSocket);

    backendSocket.on("error", function () {
      socket.destroy();
    });
    socket.on("error", function () {
      backendSocket.destroy();
    });
  });

  proxy.on("error", function () {
    socket.destroy();
  });

  proxy.end();
});

server.listen(PORT, HOST, function () {
  console.log("");
  console.log("  Echo Chat dev server");
  console.log("  Frontend: http://" + HOST + ":" + PORT);
  console.log("  Backend:  http://" + BACKEND_HOST + ":" + BACKEND_PORT + " (proxied)");
  console.log("  Proxying: " + PROXY_PREFIXES.join(", "));
  console.log("");
  console.log("  Press Ctrl+C to stop.");
  console.log("");
});

server.on("error", function (error) {
  if (error.code === "EADDRINUSE") {
    console.error(
      "Port " +
        PORT +
        " is already in use. Stop the other process or run: PORT=5501 node dev-server.js"
    );
  } else {
    console.error("Dev server error:", error.message);
  }
  process.exit(1);
});
