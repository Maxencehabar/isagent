// Live bench server: serves the repo, records what the bench page saw into bench/runs/<run>.jsonl,
// and tells the page which files the locally installed Claude in Chrome exposes to websites.
// Usage: node bench/server.js [port]
const fs = require("fs");
const path = require("path");
const { createServer } = require("../scripts/serve");
const { findExtension } = require("../test/helpers");

const RUNS = path.join(__dirname, "runs");
const EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";

function extensionInfo() {
  const ext = findExtension();
  if (!ext) return { installed: false };
  const manifest = JSON.parse(fs.readFileSync(path.join(ext.dir, "manifest.json"), "utf8"));
  const files = [];
  for (const entry of manifest.web_accessible_resources || []) {
    if ((entry.matches || []).includes("<all_urls>")) files.push(...entry.resources);
  }
  return { installed: true, id: EXTENSION_ID, version: ext.version, files };
}

const server = createServer();
const serveStatic = server.listeners("request")[0];
server.removeAllListeners("request");
server.on("request", (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/bench/ext.json") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(JSON.stringify(extensionInfo()));
  }
  if (url.pathname === "/bench/log" && req.method === "POST") {
    const run = (url.searchParams.get("run") || "run").replace(/[^A-Za-z0-9_-]/g, "");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      fs.mkdirSync(RUNS, { recursive: true });
      fs.appendFileSync(path.join(RUNS, run + ".jsonl"), body.endsWith("\n") ? body : body + "\n");
      res.writeHead(204).end();
    });
    return;
  }
  serveStatic(req, res);
});

const port = Number(process.argv[2]) || 8766;
server.listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}/bench/`));
