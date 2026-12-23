// Run: node server.js  (Node 18+, no npm install needed)
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const run = require("util").promisify(require("child_process").execFile);
// Load .env from this folder
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/);
    if (m) process.env[m[1]] ||= m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
} catch {}
const KEY = process.env.SPEECHMATICS_API_KEY || "";
const HOSTS = { eu1: "https://eu1.asr.api.speechmatics.com/v2", us1: "https://us1.asr.api.speechmatics.com/v2" };
const NATIVE = ["aac", "amr", "flac", "m4a", "mp3", "mp4", "mpeg", "ogg", "wav"];

async function convert(data, name) {
  const ext = name.split(".").pop().toLowerCase();
  if (NATIVE.includes(ext)) return [data, "audio." + ext];
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sm-"));
  try {
    const src = path.join(dir, "in"), dst = path.join(dir, "out.flac");
    await fs.promises.writeFile(src, data);
    await run("ffmpeg", ["-i", src, "-vn", "-ac", "1", "-ar", "16000", dst], { maxBuffer: 1e8 });
    return [await fs.promises.readFile(dst), "audio.flac"];
  } catch (e) {
    throw Error(e.code === "ENOENT" ? "This format needs ffmpeg. Install it and restart the server." : "ffmpeg could not read this file.");
  } finally { await fs.promises.rm(dir, { recursive: true, force: true }); }
}

http.createServer(async (req, res) => {
  const send = (code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type + "; charset=utf-8" }); res.end(body); };
  try {
    if (!/^(localhost|127\.0\.0\.1):3000$/.test(req.headers.host)) return send(403, "Forbidden", "text/plain");
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/")
      return send(200, fs.readFileSync(path.join(__dirname, "public", "index.html")), "text/html");
    if (url.pathname === "/api/config") return send(200, JSON.stringify({ hasKey: !!KEY }));
    const m = url.pathname.match(/^\/api\/jobs(?:\/(\w+)(\/transcript)?)?$/);
    if (!m) return send(404, "Not found", "text/plain");
    let target = (HOSTS[url.searchParams.get("region")] || HOSTS.eu1) + "/jobs";
    const opt = { headers: { Authorization: "Bearer " + (KEY || req.headers["x-key"] || "") } };
    if (req.method === "POST" && !m[1]) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const [audio, name] = await convert(Buffer.concat(chunks), decodeURIComponent(req.headers["x-filename"] || ""));
      const form = new FormData();
      form.append("config", decodeURIComponent(req.headers["x-config"] || ""));
      form.append("data_file", new Blob([audio]), name);
      Object.assign(opt, { method: "POST", body: form });
    } else if (m[1]) target += "/" + m[1] + (m[2] ? "/transcript?format=json-v2" : "?wait=0");
    else return send(404, "Not found", "text/plain");
    const r = await fetch(target, opt);
    send(r.status, Buffer.from(await r.arrayBuffer()));
  } catch (e) { send(400, e.message, "text/plain"); }
}).listen(3000, "127.0.0.1", () => console.log("Open http://localhost:3000"));
