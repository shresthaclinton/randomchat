const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { Server } = require("socket.io");
const { Pool } = require("pg");

const unitTest = process.env.NSFW_UNIT_TEST === "1";
function logSafe(label, error) {
  const message = error && error.message ? String(error.message).slice(0, 300) : "unknown";
  console.error(label, message.replace(/[a-f0-9-]{8,}/gi, "[id]"));
}
process.on("unhandledRejection", (error) => logSafe("UNHANDLED_REJECTION", error));
process.on("uncaughtException", (error) => logSafe("UNCAUGHT_EXCEPTION", error));

// Database is required: do not silently lose moderation records.
if (!process.env.DATABASE_URL && !unitTest) {
  console.error("DATABASE_URL is missing. Configure a PostgreSQL database in Render.");
  process.exit(1);
}
// Neon (and pg-connection-string) warn when sslmode is require/prefer/verify-ca.
// Those modes are currently treated as verify-full. Rewrite to verify-full so
// the warning stops and certificate hostname checks stay strict.
function normalizeDatabaseUrl(raw) {
  try {
    const url = new URL(raw);
    const mode = (url.searchParams.get("sslmode") || "").toLowerCase();
    if (mode === "require" || mode === "prefer" || mode === "verify-ca") {
      url.searchParams.set("sslmode", "verify-full");
    }
    return url.toString();
  } catch {
    return raw;
  }
}
const pool = unitTest
  ? { query: async () => ({ rows: [{ id: 1, n: 0 }], rowCount: 1 }) }
  : new Pool({ connectionString: normalizeDatabaseUrl(process.env.DATABASE_URL), max: 5,
  ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined });
let dbQuery = (text, params) => pool.query(text, params);
async function initializeDatabase() {
  await pool.query(`CREATE TABLE IF NOT EXISTS moderation_reports (
    id BIGSERIAL PRIMARY KEY, time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reason TEXT NOT NULL, reporter TEXT NOT NULL, reported TEXT NOT NULL,
    reported_client_id TEXT)`);
  await pool.query(`ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS reporter_client_id TEXT`);
  await pool.query(`ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS description TEXT`);
  await pool.query(`ALTER TABLE moderation_reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'`);
  await pool.query(`CREATE TABLE IF NOT EXISTS moderation_bans (
    client_id TEXT PRIMARY KEY, until_at TIMESTAMPTZ NOT NULL)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS moderation_ip_clients (
    ip_hash TEXT NOT NULL, client_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (ip_hash, client_id))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS moderation_ip_clients_hash_idx ON moderation_ip_clients(ip_hash)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS moderation_blocks (
    pair_key TEXT PRIMARY KEY)`);
  // Anonymous, persistent analytics; browser IDs already exist for moderation.
  await pool.query(`CREATE TABLE IF NOT EXISTS analytics_visitors (
    client_id TEXT PRIMARY KEY, first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS analytics_visit_days (
    client_id TEXT NOT NULL, visit_day DATE NOT NULL, PRIMARY KEY (client_id, visit_day))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS analytics_visit_days_day_idx ON analytics_visit_days(visit_day)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS analytics_chats (
    id TEXT PRIMARY KEY, started_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ,
    duration_seconds INTEGER, client_a TEXT, client_b TEXT)`);

  // Virtual gifting tables
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_wallets (
    client_id TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_gifts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL,
    price INTEGER NOT NULL
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_gift_transactions (
    id SERIAL PRIMARY KEY,
    sender_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    gift_id TEXT NOT NULL,
    price INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_coin_transactions (
    id SERIAL PRIMARY KEY,
    client_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  // Seed gift catalogue
  await pool.query(`INSERT INTO galli_gifts (id, name, emoji, price) VALUES
    ('yellow-flower', 'Yellow Flower', '🌼', 5),
    ('tea', 'Tea', '🍵', 10),
    ('chocolate', 'Chocolate', '🍫', 20),
    ('cupcake', 'Cupcake', '🧁', 20),
    ('friendship-band', 'Friendship Band', '🤝', 20),
    ('coffee', 'Coffee', '☕', 30),
    ('bouquet', 'Yellow Flower Bouquet', '💐', 50),
    ('brownie', 'Brownie', '🍫', 50),
    ('gift-box', 'Chocolate Gift Box', '🍬', 100)
  ON CONFLICT (id) DO NOTHING`);

  // Online Galli Pro: payment submissions (verified by hand) and the access they grant
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_pro_payments (
    id SERIAL PRIMARY KEY,
    client_id TEXT NOT NULL,
    txn_ref TEXT NOT NULL,
    txn_key TEXT NOT NULL UNIQUE,
    amount_npr INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS galli_pro_payments_client_idx ON galli_pro_payments(client_id)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS galli_pro_entitlements (
    client_id TEXT PRIMARY KEY,
    until_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);

  await pool.query(`CREATE INDEX IF NOT EXISTS analytics_chats_started_idx ON analytics_chats(started_at)`);
  const [savedReports, savedBans, savedBlocks] = await Promise.all([
    pool.query(`SELECT id, time, reason, reporter, reported, reported_client_id, reporter_client_id, description, status FROM moderation_reports ORDER BY id DESC LIMIT 500`),
    pool.query(`SELECT client_id, until_at FROM moderation_bans WHERE until_at > NOW()`),
    pool.query(`SELECT pair_key FROM moderation_blocks`)
  ]);
  reports.push(...savedReports.rows.reverse().map(r => ({
    id: String(r.id), time: r.time.toISOString(), reason: r.reason, reporter: r.reporter, reporterClientId: r.reporter_client_id, description: r.description || "", status: r.status,
    reported: r.reported, reportedClientId: r.reported_client_id
  })));
  for (const r of savedBans.rows) bannedIds.set(r.client_id, new Date(r.until_at).getTime());
  for (const r of savedBlocks.rows) blockedPairs.add(r.pair_key);
  await pool.query(`DELETE FROM moderation_bans WHERE until_at <= NOW()`);
  console.log("PostgreSQL moderation data loaded");
}


// Fetch credential-scoped ICE settings on the server, never commit the Metered API key.
const fallbackIceServers = [{ urls: "stun:stun.l.google.com:19302" }];
let iceCache = null;
let iceCacheUntil = 0;
function fetchMeteredIce() {
  return new Promise((resolve, reject) => {
    const key = process.env.METERED_API_KEY;
    if (!key) return reject(new Error("METERED_API_KEY missing"));
    const endpoint = new URL("https://randomchat-nepal.metered.live/api/v1/turn/credentials");
    endpoint.searchParams.set("apiKey", key);
    const request = https.get(endpoint, { timeout: 4500 }, response => {
      let body = "";
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 32768) response.destroy(new Error("ICE response too large"));
      });
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error("Metered HTTP " + response.statusCode));
        try {
          const data = JSON.parse(body);
          if (!Array.isArray(data) || data.length > 16 || !data.every(item =>
            item && (typeof item.urls === "string" || Array.isArray(item.urls)) &&
            [item.urls].flat().every(u => typeof u === "string" && /^(stun|stuns|turn|turns):/.test(u)) &&
            (!item.username || typeof item.username === "string") &&
            (!item.credential || typeof item.credential === "string")
          )) throw new Error("Invalid ICE response");
          resolve(data);
        } catch (error) { reject(error); }
      });
    });
    request.on("timeout", () => request.destroy(new Error("Metered timeout")));
    request.on("error", reject);
  });
}

// Create the website server

// SEO: serve a file with gzip/brotli compression when the client supports it.
function sendCompressed(req, res, filePath, headers) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end("Not found"); return; }
    const accept = String(req.headers["accept-encoding"] || "");
    const h = Object.assign({ "Vary": "Accept-Encoding" }, headers);
    if (/\bbr\b/.test(accept)) {
      h["Content-Encoding"] = "br";
      res.writeHead(200, h); res.end(zlib.brotliCompressSync(data));
    } else if (/\bgzip\b/.test(accept)) {
      h["Content-Encoding"] = "gzip";
      res.writeHead(200, h); res.end(zlib.gzipSync(data));
    } else { res.writeHead(200, h); res.end(data); }
  });
}
const seoPages = ["/", "/about", "/how-to-use", "/safety", "/vs-omegle", "/nepali-video-chat", "/ne", "/alternative", "/ometv-alternative", "/random-video-chat-on-mobile"];
const seoLastmod = process.env.SEO_LASTMOD || new Date().toISOString().slice(0, 10);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // Health: process is alive. No database access.
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(JSON.stringify({ status: "ok", uptime: process.uptime(), timestamp: new Date().toISOString() }));
    return;
  }

  // Readiness: PostgreSQL connectivity via SELECT 1.
  // query_timeout is handled by pg: it rejects the promise, cancels the query,
  // and returns the client to the pool. No unmanaged queries are left behind.
  if (req.method === "GET" && url.pathname === "/ready") {
    pool.query({ text: "SELECT 1", query_timeout: 2500 })
      .then(() => {
        if (res.headersSent) return;
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end(JSON.stringify({ status: "ready" }));
      })
      .catch(error => {
        console.error("READY_CHECK_FAILED", error && error.message ? error.message : error);
        if (!res.headersSent) {
          res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          res.end(JSON.stringify({ status: "not ready" }));
        }
      });
    return;
  }

  // Payment QR for Online Galli Pro
  if (req.method === "GET" && url.pathname === "/assets/pay-qr.jpg") {
    const p = path.join(__dirname, "assets", "pay-qr.jpg");
    fs.stat(p, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": stat.size, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
      fs.createReadStream(p).pipe(res);
    });
    return;
  }
  // SEO: Open Graph image and favicon
  if (req.method === "GET" && url.pathname === "/assets/og-image.png") {
    const p = path.join(__dirname, "assets", "og-image.png");
    fs.stat(p, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": stat.size, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
      fs.createReadStream(p).pipe(res);
    });
    return;
  }
  if (req.method === "GET" && (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico")) {
    const p = path.join(__dirname, "favicon.svg");
    fs.stat(p, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Content-Length": stat.size, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
      fs.createReadStream(p).pipe(res);
    });
    return;
  }
  // Serve only bundled photorealistic face-effect images.
  if (req.method === "GET" && /^\/assets\/face-effects\/[a-z-]+\.png$/.test(url.pathname)) {
    const fileName = url.pathname.slice("/assets/face-effects/".length);
    const assetPath = path.join(__dirname, "assets", "face-effects", fileName);
    fs.stat(assetPath, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Face effect not found"); return; }
      res.writeHead(200, {"Content-Type":"image/png","Content-Length":stat.size,"Cache-Control":"public, max-age=604800","X-Content-Type-Options":"nosniff"});
      fs.createReadStream(assetPath).pipe(res);
    });
    return;
  }
  // Serve the approved brown Oxford shoe cursor image.
  if (req.method === "GET" && url.pathname === "/assets/shoe-cursor.png") {
    const assetPath = path.join(__dirname, "assets", "shoe-cursor.png");
    fs.stat(assetPath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Shoe cursor not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": stat.size,
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff"
      });
      fs.createReadStream(assetPath).pipe(res);
    });
    return;
  }

  // Serve only the packaged NPL PNG assets. Do not expose arbitrary files.
  if (req.method === "GET" && /^\/assets\/npl\/[a-z0-9-]+\.png$/.test(url.pathname)) {
    const fileName = url.pathname.slice("/assets/npl/".length);
    const assetPath = path.join(__dirname, "assets", "npl", fileName);
    fs.stat(assetPath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Image not found"); return;
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": stat.size,
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff"
      });
      fs.createReadStream(assetPath).pipe(res);
    });
    return;
  }


  // Socket.IO requests are handled automatically
  // by the Socket.IO server attached below.

  if (url.pathname === "/api/ice-servers" && req.method === "GET") {
    const respond = (iceServers, enabled) => {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(JSON.stringify({ iceServers, turnAvailable: enabled }));
    };
    if (!process.env.METERED_API_KEY) { respond(fallbackIceServers, false); return; }
    if (iceCache && Date.now() < iceCacheUntil) { respond(iceCache, true); return; }
    fetchMeteredIce().then(ice => {
      iceCache = ice;
      iceCacheUntil = Date.now() + 60_000;
      respond(ice, true);
    }).catch(error => {
      console.warn("TURN_ICE_FETCH_FAILED", error.message);
      respond(fallbackIceServers, false);
    });
    return;
  }

  // Private developer reset. The secret is stored only in Render environment variables.
  if (url.pathname === "/developer-reset" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>RandomChat developer reset</title><style>body{font:16px system-ui;background:#10131b;color:white;max-width:480px;margin:8vh auto;padding:20px}input,button{font:inherit;padding:14px;border-radius:8px;width:100%;box-sizing:border-box;margin-top:12px}button{background:#18a86b;color:white;border:0;cursor:pointer}</style></head><body><h2>Developer testing reset</h2><p>Private testing only. This clears temporary server blocks and the blocked list on <strong>this browser</strong>. Repeat on each test device.</p><form id="form"><input id="secret" type="password" autocomplete="off" placeholder="Developer reset secret" required><button>Reset testing blocks</button></form><p id="result" role="status"></p><script>document.getElementById('form').onsubmit=async(e)=>{e.preventDefault();const result=document.getElementById('result');result.textContent='Resetting…';try{const response=await fetch('/api/developer/reset-blocks',{method:'POST',headers:{'Content-Type':'application/json','X-Developer-Reset-Token':document.getElementById('secret').value},body:'{}'});if(!response.ok)throw Error(response.status===401?'Incorrect password or reset not configured':'Reset failed');localStorage.removeItem('randomchat-blocked-ids');result.textContent='Reset complete on this browser. Refresh RandomChat. Repeat on your other test devices.';document.getElementById('secret').value='';}catch(err){result.textContent=err.message;}};</script></body></html>`);
    return;
  }
  if (url.pathname === "/api/developer/reset-blocks" && req.method === "POST") {
    const configured = process.env.DEVELOPER_RESET_TOKEN || "";
    const provided = req.headers["x-developer-reset-token"] || "";
    const a = Buffer.from(configured);
    const b = Buffer.from(typeof provided === "string" ? provided : "");
    if (a.length < 24 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    pool.query("DELETE FROM moderation_blocks").then(() => {
      blockedPairs.clear();
      for (const client of io.sockets.sockets.values()) client.data.blocked = [];
      console.log("DEVELOPER_TEST_BLOCK_RESET", new Date().toISOString());
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true }));
    }).catch(error => {
      console.error("RESET_DB_ERROR", error);
      res.writeHead(503); res.end("Database unavailable");
    });
    return;
  }
  // Private beta admin panel: separate secret from developer reset.
  if (url.pathname === "/admin" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" });
    fs.createReadStream(path.join(__dirname, "admin.html")).pipe(res);
    return;
  }
  if(url.pathname==='/api/owner/unlock'&&req.method==='POST'){
    let body='';req.on('data',chunk=>{body+=chunk;if(body.length>2048)req.destroy();});
    req.on('end',()=>{let provided='';try{provided=JSON.parse(body).password||'';}catch{}
      const ok=safeSecretMatch(provided);
      res.writeHead(ok?200:401,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(ok?{ok:true,ticket:ownerTicket(),expiresInSeconds:7200}:{ok:false,error:'Incorrect admin password'}));
    });return;
  }
  if (url.pathname.startsWith("/api/admin/")) {
    const configured = process.env.ADMIN_DASHBOARD_TOKEN || "";
    const provided = req.headers["x-admin-token"];
    const a = Buffer.from(configured);
    const b = Buffer.from(typeof provided === "string" ? provided : "");
    if (a.length < 24 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: "Invalid admin token or not configured" }));
      return;
    }
    if (url.pathname === "/api/admin/overview" && req.method === "GET") {
      const now = Date.now();
      for (const [id, until] of bannedIds) if (until <= now) bannedIds.delete(id);
      const activeChatSeconds = [...chatStarts.values()].reduce((sum, start) => sum + Math.max(0, Math.round((now - start) / 1000)), 0);
      let dailyAnalytics;
      try {
        // Nepal calendar day; counts are derived from PostgreSQL, not process memory.
        const r = await pool.query(`WITH bounds AS (
          SELECT ((NOW() AT TIME ZONE 'Asia/Kathmandu')::date)::timestamp AT TIME ZONE 'Asia/Kathmandu' AS start_at,
                 (((NOW() AT TIME ZONE 'Asia/Kathmandu')::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu') AS end_at,
                 (NOW() AT TIME ZONE 'Asia/Kathmandu')::date AS today
        ) SELECT
          (SELECT COUNT(*) FROM analytics_visit_days v, bounds b WHERE v.visit_day=b.today)::int AS visitors_today,
          (SELECT COUNT(*) FROM analytics_visitors v, bounds b WHERE v.first_seen>=b.start_at AND v.first_seen<b.end_at)::int AS new_visitors_today,
          (SELECT COUNT(*) FROM analytics_visit_days v JOIN analytics_visitors u USING(client_id), bounds b WHERE v.visit_day=b.today AND u.first_seen<b.start_at)::int AS returning_visitors_today,
          (SELECT COUNT(DISTINCT client_id) FROM analytics_visit_days v, bounds b WHERE v.visit_day BETWEEN b.today-29 AND b.today)::int AS visitors_30d,
          (SELECT COUNT(DISTINCT client_id) FROM analytics_visit_days v, bounds b WHERE v.visit_day=b.today)::int AS dau,
          (SELECT COUNT(DISTINCT client_id) FROM analytics_visit_days v, bounds b WHERE v.visit_day BETWEEN b.today-29 AND b.today)::int AS mau,
          (SELECT COUNT(*) FROM analytics_chats c, bounds b WHERE c.started_at>=b.start_at AND c.started_at<b.end_at)::int AS chats_started_today,
          (SELECT COUNT(*) FROM analytics_chats c, bounds b WHERE c.ended_at>=b.start_at AND c.ended_at<b.end_at)::int AS chats_completed_today,
          (SELECT COALESCE(SUM(duration_seconds),0) FROM analytics_chats c, bounds b WHERE c.ended_at>=b.start_at AND c.ended_at<b.end_at)::bigint AS completed_chat_seconds_today,
          (SELECT COALESCE(ROUND(AVG(duration_seconds)),0) FROM analytics_chats c, bounds b WHERE c.ended_at>=b.start_at AND c.ended_at<b.end_at)::int AS average_completed_chat_seconds_today,
          (SELECT COUNT(DISTINCT cid) FROM (
            SELECT client_a AS cid FROM analytics_chats c, bounds b WHERE c.started_at>=b.start_at AND c.started_at<b.end_at
            UNION SELECT client_b AS cid FROM analytics_chats c, bounds b WHERE c.started_at>=b.start_at AND c.started_at<b.end_at
          ) q WHERE cid IS NOT NULL)::int AS unique_chatters_today,
          (SELECT COUNT(DISTINCT current_day.client_id) FROM analytics_visit_days current_day
            JOIN analytics_visit_days prior ON prior.client_id=current_day.client_id, bounds b
            WHERE current_day.visit_day=b.today AND prior.visit_day BETWEEN b.today-7 AND b.today-1)::int AS returned_within_7d_today`);
        dailyAnalytics = r.rows[0];
      } catch (error) {
        console.error('ANALYTICS_OVERVIEW_ERROR', error);
        dailyAnalytics = { error: 'Analytics temporarily unavailable' };
      }
      const payload = { ok: true, ownerTicket: ownerTicket(), dailyAnalytics, monitor: { ...monitor, activeChatSeconds, totalChatSeconds: monitor.completedChatSeconds + activeChatSeconds, estimatedAverageChatSeconds: monitor.matches ? Math.round((monitor.completedChatSeconds + activeChatSeconds) / monitor.matches) : 0, scope: "Current server process only; resets on restart", turnBytes: null }, icePaths: icePathOverview(), online: io.engine.clientsCount, waiting: waiting.filter(id => io.sockets.sockets.has(id)).length, activeChats: partners.size / 2, reports: reports.slice(-100).reverse().map(r => ({...r, uniqueReporters: new Set(reports.filter(x => x.reportedClientId && x.reportedClientId === r.reportedClientId && x.reporterClientId).map(x => x.reporterClientId)).size || (r.reporterClientId ? 1 : null)})), bans: [...bannedIds].map(([clientId, until]) => ({ clientId, until: new Date(until).toISOString() })) };
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(payload));
      return;
    }
    if (url.pathname === "/api/admin/report-status" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; if (body.length > 2048) req.destroy(); });
      req.on("end", async () => {
        let input;
        try { input = JSON.parse(body); } catch { input = {}; }
        if (!/^[0-9]+$/.test(String(input.id || "")) || !["pending", "dismissed", "confirmed"].includes(input.status)) {
          res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "Invalid report or status" })); return;
        }
        try {
          const result = await pool.query("UPDATE moderation_reports SET status = $1 WHERE id = $2 RETURNING id", [input.status, input.id]);
          if (!result.rowCount) { res.writeHead(404); res.end("Report not found"); return; }
          for (const r of reports) if (r.id === String(input.id)) r.status = input.status;
          console.log("ADMIN_REPORT_REVIEW", JSON.stringify({ id: input.id, status: input.status }));
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify({ ok: true }));
        } catch (error) { console.error("REPORT_REVIEW_DB_ERROR", error); res.writeHead(503); res.end("Database unavailable"); }
      });
      return;
    }
    if (url.pathname === "/api/admin/ban" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; if (body.length > 2048) req.destroy(); });
      req.on("end", () => {
        let input;
        try { input = JSON.parse(body); } catch { input = {}; }
        const clientId = input.clientId;
        const hours = Number(input.hours);
        if (typeof clientId !== "string" || !idPattern.test(clientId) || ![1,24,168].includes(hours)) {
          res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "Invalid user ID or duration" })); return;
        }
        const until = Date.now() + hours * 3600000;
        pool.query(`INSERT INTO moderation_bans (client_id, until_at) VALUES ($1, $2)
          ON CONFLICT (client_id) DO UPDATE SET until_at = EXCLUDED.until_at`,
          [clientId, new Date(until)]).then(() => {
          bannedIds.set(clientId, until);
          for (const sock of io.sockets.sockets.values()) {
            if (sock.data.clientId === clientId) { sock.emit("moderation-warning", "Access temporarily restricted."); sock.disconnect(true); }
          }
          console.log("ADMIN_BAN", JSON.stringify({ clientId, hours, time: new Date().toISOString() }));
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify({ ok: true }));
        }).catch(error => { console.error("BAN_DB_ERROR", error); res.writeHead(503); res.end(JSON.stringify({ ok: false, error: "Database unavailable" })); });
      });
      return;
    }
    if (url.pathname === "/api/admin/unban" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; if (body.length > 2048) req.destroy(); });
      req.on("end", () => {
        let input;
        try { input = JSON.parse(body); } catch { input = {}; }
        const clientId = input.clientId;
        if (typeof clientId !== "string" || !idPattern.test(clientId)) {
          res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "Invalid user ID" })); return;
        }
        pool.query("DELETE FROM moderation_bans WHERE client_id = $1", [clientId]).then(() => {
          bannedIds.delete(clientId);
          console.log("ADMIN_UNBAN");
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify({ ok: true }));
        }).catch(error => { console.error("UNBAN_DB_ERROR", error); res.writeHead(503); res.end(JSON.stringify({ ok: false, error: "Database unavailable" })); });
      });
      return;
    }
    if (url.pathname === "/api/admin/pro-payments" && req.method === "GET") {
      pool.query("SELECT id, client_id, txn_ref, amount_npr, status, created_at, reviewed_at FROM galli_pro_payments ORDER BY (status = 'pending') DESC, id DESC LIMIT 200").then(r => {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, priceNpr: PRO_PRICE_NPR, days: PRO_DAYS, payments: r.rows.map(p => ({
          id: String(p.id), clientId: p.client_id, txnRef: p.txn_ref, amount: p.amount_npr, status: p.status,
          createdAt: new Date(p.created_at).toISOString(), reviewedAt: p.reviewed_at ? new Date(p.reviewed_at).toISOString() : null })) }));
      }).catch(error => { console.error("PRO_LIST_DB_ERROR", error); res.writeHead(503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: "Database unavailable" })); });
      return;
    }
    if (url.pathname === "/api/admin/pro-review" && req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; if (body.length > 2048) req.destroy(); });
      req.on("end", async () => {
        let input;
        try { input = JSON.parse(body); } catch { input = {}; }
        const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
        if (!/^[0-9]{1,12}$/.test(String(input.id || "")) || !["approve", "reject"].includes(input.decision)) { send(400, { ok: false, error: "Invalid payment or decision" }); return; }
        let db;
        try {
          db = await pool.connect();
          await db.query("BEGIN");
          const p = await db.query("SELECT client_id, status FROM galli_pro_payments WHERE id = $1 FOR UPDATE", [input.id]);
          if (!p.rowCount) { await db.query("ROLLBACK"); send(404, { ok: false, error: "Payment not found" }); return; }
          if (p.rows[0].status !== "pending") { await db.query("ROLLBACK"); send(409, { ok: false, error: "This payment was already reviewed" }); return; }
          const clientId = p.rows[0].client_id;
          if (input.decision === "approve") {
            const days = PRO_DAYS === 0 ? 36500 : PRO_DAYS;
            await db.query("UPDATE galli_pro_payments SET status = 'approved', reviewed_at = NOW() WHERE id = $1", [input.id]);
            await db.query(`INSERT INTO galli_pro_entitlements (client_id, until_at, updated_at) VALUES ($1, NOW() + make_interval(days => $2::int), NOW())
              ON CONFLICT (client_id) DO UPDATE SET until_at = GREATEST(galli_pro_entitlements.until_at, NOW()) + make_interval(days => $2::int), updated_at = NOW()`, [clientId, days]);
          } else {
            await db.query("UPDATE galli_pro_payments SET status = 'rejected', reviewed_at = NOW() WHERE id = $1", [input.id]);
          }
          await db.query("COMMIT");
          console.log("ADMIN_PRO_REVIEW", JSON.stringify({ id: input.id, decision: input.decision, clientId }));
          for (const sock of io.sockets.sockets.values()) { if (sock.data.clientId === clientId) void sendProStatus(sock); }
          send(200, { ok: true });
        } catch (error) {
          try { if (db) await db.query("ROLLBACK"); } catch (_) {}
          console.error("PRO_REVIEW_DB_ERROR", error); send(503, { ok: false, error: "Database unavailable" });
        } finally { if (db) db.release(); }
      });
      return;
    }
    if (url.pathname === "/api/admin/holds" && req.method === "GET") {
      const now = Date.now();
      const holds = [...bannedIds].filter(([, until]) => until > now).map(([clientId, until]) => ({ clientId, until: new Date(until).toISOString() }));
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, holds }));
      return;
    }
    res.writeHead(404); res.end("Not found"); return;
  }
  if (req.method === "GET" && url.pathname === "/robots.txt") {
    const base = (process.env.PUBLIC_BASE_URL || "https://onlinegalli.com").replace(/\/$/, "");
    const body = "User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /developer/\nDisallow: /developer-reset\nSitemap: " + base + "/sitemap.xml\n";
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
    res.end(body);
    return;
  }
  if (req.method === "GET" && url.pathname === "/sitemap.xml") {
    const base = (process.env.PUBLIC_BASE_URL || "https://onlinegalli.com").replace(/\/$/, "");
    const urls = seoPages.map(route => `  <url><loc>${base}${route === "/" ? "/" : route}</loc><lastmod>${seoLastmod}</lastmod></url>`).join("\n");
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
    res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
    res.end(body);
    return;
  }

  if (req.method === "GET" && url.pathname === "/seo-style.css") {
    const cssPath = path.join(__dirname, "seo-style.css");
    fs.stat(cssPath, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" });
      fs.createReadStream(cssPath).pipe(res);
    });
    return;
  }


  // Serve self-hosted NSFW model files
  if (req.method === "GET" && url.pathname.startsWith("/models/nsfw/")) {
    const fileName = url.pathname.slice("/models/nsfw/".length);
    if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) { res.writeHead(400); res.end("Bad request"); return; }
    const modelPath = path.join(__dirname, "models", "nsfw", fileName);
    fs.stat(modelPath, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      const ext = path.extname(fileName);
      const type = ext === ".json" ? "application/json" : "application/octet-stream";
      res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" });
      fs.createReadStream(modelPath).pipe(res);
    });
    return;
  }


  if (req.method === "GET" && url.pathname === "/nsfw-detection.js") {
    const jsPath = path.join(__dirname, "nsfw-detection.js");
    sendCompressed(req, res, jsPath, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "public, max-age=3600" });
    return;
  }

  const policyPages = { "/about": "about.html", "/privacy": "privacy.html", "/terms": "terms.html", "/guidelines": "guidelines.html", "/how-to-use": "how-to-use.html", "/safety": "safety.html", "/vs-omegle": "vs-omegle.html", "/nepali-video-chat": "nepali-video-chat.html", "/alternative": "alternative.html", "/ne": "ne.html", "/ometv-alternative": "ometv-alternative.html", "/random-video-chat-on-mobile": "random-video-chat-on-mobile.html" };
  if (req.method === "GET" && policyPages[url.pathname]) {
    sendCompressed(req, res, path.join(__dirname, policyPages[url.pathname]), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" });
    return;
  }
  if (req.method === "GET" && url.pathname === "/google5e23824073191d84.html") {
    const verifyPath = path.join(__dirname, "google5e23824073191d84.html");
    fs.stat(verifyPath, (err, stat) => {
      if (err || !stat.isFile()) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
      fs.createReadStream(verifyPath).pipe(res);
    });
    return;
  }
  if (url.pathname !== "/" && url.pathname !== "/index.html") {
    res.writeHead(404);
    res.end("Page not found");
    return;
  }

  sendCompressed(req, res, path.join(__dirname, "index.html"), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" });
});

// Attach Socket.IO to the same HTTP server
const io = new Server(server, { maxHttpBufferSize: 200 * 1024 });

// Users waiting to be matched
const waiting = [];

// Store connected partners
const partners = new Map();
// Ephemeral connection-path reports; cleared on disconnect and restart.
// Reports describe the browser-selected ICE candidate pair, not billed bandwidth.
const icePaths = new Map();
function icePathOverview() {
  const now = Date.now();
  const counts = { p2p: 0, turn: 0, unknown: 0 };
  const seen = new Set();
  for (const [id, other] of partners) {
    const key = [id, other].sort().join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    const a = icePaths.get(id), b = icePaths.get(other);
    const fresh = x => x && now - x.at < 20000 && x.partner === partners.get(x.id);
    const x = fresh(a) ? a.path : 'unknown';
    const y = fresh(b) ? b.path : 'unknown';
    // Both sides must report before classifying a call.
    if (x === 'turn' || y === 'turn') counts.turn++;
    else if (x === 'p2p' && y === 'p2p') counts.p2p++;
    else counts.unknown++;
  }
  return { ...counts, observedCalls: counts.p2p + counts.turn, note: 'Live ICE path samples only; no TURN bytes or historical totals' };
}

// V4: transient game state, scoped to the currently matched pair.
const games = new Map();
const ogHangWords=[['MOUNTAIN','Nature / geography'],['KATHMANDU','City in Nepal'],['GUITAR','Musical instrument'],['CAMERA','Electronic device'],['ELEPHANT','Animal'],['SUNSHINE','Weather / nature'],['RAINBOW','Nature / sky'],['PIZZA','Food'],['FOOTBALL','Sport'],['BUTTERFLY','Insect'],['MONKEY','Animal'],['BICYCLE','Transport']];
const ogSpinTasks=['Tell a joke','Sing for 10 seconds','Show a dance move','Share a fun fact','Do a funny impression','Ask a surprising question'];
function ogNewFreeGame(g){
 g.finished=false;g.winner=null;g.turn=0;g.round=(g.round||0)+1;
 if(g.type==='connect4')g.board=Array(42).fill(null);
 if(g.type==='hangman'){const entry=ogHangWords[crypto.randomInt(ogHangWords.length)];g.word=entry[0];g.category=entry[1];g.used=[];g.wrong=0;}
 if(g.type==='spin')g.result='';
 if(g.type==='draw'){g.word=ogHangWords[crypto.randomInt(ogHangWords.length)][0].toLowerCase();g.strokes=[];g.drawer=(g.round-1)%2;}
}
function ogEmitFreeGame(g){
 [g.inviter,g.invitee].forEach((id,i)=>{
  const base={type:g.type,you:i,turn:g.turn,finished:g.finished,winner:g.winner};
  if(g.type==='connect4'){base.board=g.board;base.message=g.finished?(g.winner===null?'Draw!':g.winner===i?'You win!':'Partner wins!'):undefined;}
  if(g.type==='hangman'){base.masked=g.word.split('').map(ch=>g.used.includes(ch)?ch:'_').join('');base.category=g.category;base.used=g.used;base.wrong=g.wrong;base.word=g.finished?g.word:undefined;base.message=g.finished?(g.winner===null?'Game over':g.winner===i?'You win!':'Partner wins!'):undefined;}
  if(g.type==='spin'){base.result=g.result;base.message=g.result?'Next spin: '+(g.turn===i?'yours':'partner’s'):'Take turns spinning';}
  if(g.type==='draw'){base.drawer=g.drawer;base.word=(g.drawer===i||g.finished)?g.word:undefined;base.strokes=g.strokes;base.message=g.finished?(g.winner===i?'Correct guess!':'Round finished'):undefined;}
  io.to(id).emit('galli-free-state',base);
 });
}

// Beta test access only. Production must use verified paid entitlements.
// Owner entitlement: short-lived HMAC token derived from the existing dashboard secret.
const proPreviewEnabled = false;
function adminSecret(){const secret=process.env.ADMIN_DASHBOARD_TOKEN||'';return secret.length>=24?secret:null;}
function safeSecretMatch(value){const secret=adminSecret();if(!secret||typeof value!=='string')return false;const a=Buffer.from(secret),b=Buffer.from(value);return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function ownerTicket(){const exp=Date.now()+2*60*60*1000;const payload=String(exp);const signature=crypto.createHmac('sha256',adminSecret()).update('onlinegalli-owner:'+payload).digest('hex');return payload+'.'+signature;}
function validateOwnerTicket(ticket){if(typeof ticket!=='string'||ticket.length>160)return false;const parts=ticket.split('.');if(parts.length!==2||!/^[0-9]{13}$/.test(parts[0])||!/^[a-f0-9]{64}$/.test(parts[1]))return false;const exp=Number(parts[0]);if(exp<Date.now()||exp>Date.now()+2*60*60*1000)return false;const secret=adminSecret();if(!secret)return false;const expected=crypto.createHmac('sha256',secret).update('onlinegalli-owner:'+parts[0]).digest('hex');return crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(parts[1]));}
// ---- Online Galli Pro (paid by bank QR, verified manually in /admin) ----
const PRO_PRICE_NPR = Math.max(1, parseInt(process.env.PRO_PRICE_NPR || "50", 10) || 50);
const PRO_DAYS = (() => { const n = parseInt(process.env.PRO_DAYS || "30", 10); return Number.isFinite(n) && n >= 0 ? n : 30; })(); // 0 = lifetime
const proSubmitTimes = new Map();
function hasPro(socket){return socket.data.owner===true || (socket.data.proVerified===true && Date.now() < (socket.data.proUntilMs||0));}
async function sendProStatus(socket){
  const clientId = socket.data.clientId;
  let untilMs = 0, latest = null;
  if (clientId) {
    try {
      const e = await pool.query("SELECT until_at FROM galli_pro_entitlements WHERE client_id = $1 AND until_at > NOW()", [clientId]);
      untilMs = e.rowCount ? new Date(e.rows[0].until_at).getTime() : 0;
      const p = await pool.query("SELECT status FROM galli_pro_payments WHERE client_id = $1 ORDER BY id DESC LIMIT 1", [clientId]);
      latest = p.rowCount ? p.rows[0].status : null;
    } catch (error) { console.error("PRO_STATUS_DB_ERROR", error); return; }
  }
  socket.data.proUntilMs = untilMs;
  socket.data.proVerified = untilMs > Date.now();
  socket.emit("galli-pro-status", { active: socket.data.proVerified, until: untilMs ? new Date(untilMs).toISOString() : null,
    lifetime: PRO_DAYS === 0, priceNpr: PRO_PRICE_NPR, days: PRO_DAYS, latestPayment: latest });
}

const previousBySocket = new Map();
const reconnectRequests = new Map();
const snakesLadders = {4:14,9:31,20:38,28:84,40:59,51:67,63:81,71:91,17:7,54:34,62:19,64:60,87:24,93:73,95:75,99:78};
function emitBoardGame(key,g){
 for(const id of [g.inviter,g.invitee]) io.to(id).emit('galli-board-state',{
  type:g.type, you:id===g.inviter?0:1, turn:g.turn, positions:g.positions,
  lastRoll:g.lastRoll, finished:g.finished, winner:g.winner,
  tokens:g.tokens||null, canRoll:!g.finished&&g.turn===(id===g.inviter?0:1)
 });
}
function beginBoardGame(key,g){
 g.positions=[0,0];g.tokens=g.type==='ludo'?[[0,0,0,0],[0,0,0,0]]:null;
 g.turn=0;g.lastRoll=null;g.finished=false;g.winner=null;
 emitBoardGame(key,g);
}

const reactionTimes = new Map();
const textTimes = new Map();
// Original text-only supporter labels. No official team logos are distributed.
const supporterTeams = new Set(["", "Biratnagar Kings", "Chitwan Rhinos", "Janakpur Bolts", "Kathmandu Gurkhas", "Karnali Yaks", "Lumbini Lions", "Pokhara Avengers", "Sudurpaschim Royals"]);
const positiveReactions = new Set(["👍","👏","🎉","🙌","✨","😂"]);
const winningLines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function gamePair(socket) {
  const other = partners.get(socket.id);
  return other ? {other,key:pairKey(socket.id,other)} : null;
}
const wouldRatherQuestions=[
 {q:"Would you rather explore the mountains or the ocean?",options:["Mountains","Ocean"]},
 {q:"Would you rather travel to the past or the future?",options:["Past","Future"]},
 {q:"Would you rather have unlimited books or unlimited movies?",options:["Books","Movies"]},
 {q:"Would you rather fly or become invisible?",options:["Fly","Invisible"]},
 {q:"Would you rather live in a big city or a quiet village?",options:["Big city","Quiet village"]},
 {q:"Would you rather speak every language or play every instrument?",options:["Every language","Every instrument"]},
 {q:"Would you rather always have summer or always have winter?",options:["Summer","Winter"]},
 {q:"Would you rather explore space or the deep sea?",options:["Space","Deep sea"]}
];
function sendExtraGameState(key,g){
 const ids=[g.inviter,g.invitee],finished=ids.every(id=>Object.hasOwn(g.choices,id));
 for(const id of ids){
  const other=id===g.inviter?g.invitee:g.inviter;
  const base={type:g.type,finished,chosen:Object.hasOwn(g.choices,id)};
  if(g.type==="rps"){
   base.you=id===g.inviter?"A":"B";
   if(finished){
    const a=g.choices[id],b=g.choices[other];
    base.yourChoice=a;base.theirChoice=b;
    base.result=a===b?"draw":({rock:"scissors",paper:"rock",scissors:"paper"}[a]===b?base.you:"other");
   }
  }else{
   const q=wouldRatherQuestions[g.questionIndex%wouldRatherQuestions.length];
   base.question=q.q;base.options=q.options;
   if(finished){base.yourChoice=q.options[g.choices[id]];base.theirChoice=q.options[g.choices[other]];}
  }
  io.to(id).emit("galli-extra-game-state",base);
 }
}
function clearGame(socket) {
  const pair=gamePair(socket);
  if(pair) {games.delete(pair.key);io.to(pair.other).emit("galli-game-ended");}
}

// Lightweight process-lifetime metrics. Reset whenever Render restarts.
const monitor = { startedAt: new Date().toISOString(), connections: 0, matches: 0, completedChatSeconds: 0, longestChatSeconds: 0 };
const chatStarts = new Map();
const analyticsSessions = new Map();
function persistAnalytics(sql, params) {
  pool.query(sql, params).catch(error => console.error('ANALYTICS_WRITE_ERROR', error));
}
function recordVisitor(clientId) {
  // PostgreSQL uses Nepal time for the visit-day key; one row per browser/day.
  persistAnalytics(`INSERT INTO analytics_visitors (client_id) VALUES ($1)
    ON CONFLICT(client_id) DO UPDATE SET last_seen=NOW()`, [clientId]);
  persistAnalytics(`INSERT INTO analytics_visit_days (client_id, visit_day)
    VALUES ($1, (NOW() AT TIME ZONE 'Asia/Kathmandu')::date)
    ON CONFLICT DO NOTHING`, [clientId]);
}

function closeChatTimer(a, b) {
  const key = pairKey(a, b);
  const started = chatStarts.get(key);
  if (started === undefined) return;
  const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
  monitor.completedChatSeconds += seconds;
  monitor.longestChatSeconds = Math.max(monitor.longestChatSeconds, seconds);
  chatStarts.delete(key);
  const session = analyticsSessions.get(key);
  if (session) {
    analyticsSessions.delete(key);
    persistAnalytics(`INSERT INTO analytics_chats(id, started_at, ended_at, duration_seconds, client_a, client_b)
      VALUES($1,$2,NOW(),$3,$4,$5)
      ON CONFLICT(id) DO UPDATE SET ended_at=EXCLUDED.ended_at, duration_seconds=EXCLUDED.duration_seconds`,
      [session.id, new Date(session.started), seconds, session.a, session.b]);
  }
}

// Beta moderation state: kept in memory until the server restarts.
const reports = [];
const bannedIds = new Map(); // Temporary bans: in-memory beta version.
const reportTimes = new Map();
const skipTimes = new Map();
const recentPartners = new Map();
const blockedPairs = new Set();
const allowedReasons = new Set(["nudity", "harassment", "hate", "spam", "underage", "other"]);
const idPattern = /^[a-f0-9-]{36}$/i;
const pairKey = (a, b) => [a, b].sort().join(":");
function rateLimited(map, id, limit, windowMs) {
  const now = Date.now();
  const history = (map.get(id) || []).filter(t => now - t < windowMs);
  if (history.length >= limit) { map.set(id, history); return true; }
  history.push(now); map.set(id, history); return false;
}

function asObject(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}
function holdMessage() {
  const email = process.env.SAFETY_CONTACT_EMAIL || "";
  if (typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length < 80) {
    return "Access is on hold for 24 hours pending review. If this is a mistake, email " + email + ".";
  }
  return "Access is on hold for 24 hours pending review. If this is a mistake, use the safety contact in the Community Guidelines.";
}
function clientIp(socket) {
  const fwd = socket.handshake && socket.handshake.headers && socket.handshake.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0 && fwd.length < 200) return fwd.split(",")[0].trim();
  return (socket.handshake && socket.handshake.address) || "";
}
function ipHash(ip) {
  const secret = process.env.BAN_IP_HMAC_SECRET || "";
  if (typeof secret !== "string" || secret.length < 16 || !ip) return null;
  return crypto.createHmac("sha256", secret).update(String(ip)).digest("hex");
}
const NSFW_CLASSES = ["Porn", "Hentai", "Sexy", "Neutral", "Drawing"];
function sanitizeNsfwPayload(value) {
  const data = asObject(value);
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const confidence = data.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  const category = NSFW_CLASSES.includes(data.category) ? data.category : "";
  const scores = {};
  const rawScores = asObject(data.scores);
  if (data.scores && typeof data.scores === "object" && !Array.isArray(data.scores)) {
    for (const name of NSFW_CLASSES) {
      const n = rawScores[name];
      if (typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1) scores[name] = Math.round(n * 1000) / 1000;
    }
  }
  const strikes = typeof data.strikes === "number" && Number.isFinite(data.strikes) ? Math.max(0, Math.min(20, Math.floor(data.strikes))) : 0;
  const packed = JSON.stringify({ confidence: Math.round(confidence * 1000) / 1000, category, scores, strikes, at: Date.now() });
  return { confidence, category, scores, strikes, description: packed.length > 1000 ? packed.slice(0, 1000) : packed };
}
const nsfwRemoteHits = [];
const nsfwRemoteTimes = new Map();
const nsfwLocalTimes = new Map();
const nsfwReporterTargets = new Map();
function evaluateRemoteReports(reportedId, reporterId, confidence, now) {
  const windowMs = 15 * 60 * 1000;
  for (let i = nsfwRemoteHits.length - 1; i >= 0; i--) {
    if (now - nsfwRemoteHits[i].at > windowMs) nsfwRemoteHits.splice(i, 1);
  }
  if (confidence >= 0.5) nsfwRemoteHits.push({ reportedId, reporterId, at: now, confidence });
  const reporters = new Set();
  for (const hit of nsfwRemoteHits) {
    if (hit.reportedId === reportedId && now - hit.at <= windowMs && hit.confidence >= 0.5) reporters.add(hit.reporterId);
  }
  return { hold: reporters.size >= 2, reporters: reporters.size };
}
function noteReporterSpread(reporterId, reportedId, now) {
  const windowMs = 10 * 60 * 1000;
  const history = (nsfwReporterTargets.get(reporterId) || []).filter(item => now - item.at < windowMs);
  history.push({ id: reportedId, at: now });
  nsfwReporterTargets.set(reporterId, history);
  const distinct = new Set(history.map(item => item.id));
  if (distinct.size >= 4) console.warn("NSFW_REPORTER_FLAG", { partners: distinct.size });
}
async function placeHold(clientId, ms) {
  const until = Date.now() + ms;
  const next = Math.max(bannedIds.get(clientId) || 0, until);
  await dbQuery(`INSERT INTO moderation_bans (client_id, until_at) VALUES ($1, $2)
    ON CONFLICT (client_id) DO UPDATE SET until_at = GREATEST(moderation_bans.until_at, EXCLUDED.until_at)`,
    [clientId, new Date(next)]);
  bannedIds.set(clientId, next);
}
async function rememberReport(report) {
  const result = await dbQuery(`INSERT INTO moderation_reports (reason, reporter, reported, reported_client_id, reporter_client_id, description, status)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [report.reason, report.reporter, report.reported, report.reportedClientId, report.reporterClientId, report.description, report.status]);
  report.id = String(result.rows[0].id);
  report.time = new Date().toISOString();
  reports.push(report);
  if (reports.length > 500) reports.shift();
}
async function noteIpClient(socket, clientId) {
  const hash = ipHash(clientIp(socket));
  if (!hash) return;
  await dbQuery(`INSERT INTO moderation_ip_clients (ip_hash, client_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [hash, clientId]);
}
async function ipEvasionHold(socket, clientId) {
  const hash = ipHash(clientIp(socket));
  if (!hash) return false;
  const result = await dbQuery(`SELECT COUNT(DISTINCT c.client_id)::int AS n
    FROM moderation_ip_clients c
    JOIN moderation_bans b ON b.client_id = c.client_id
    WHERE c.ip_hash = $1 AND b.until_at > NOW() AND c.client_id <> $2`, [hash, clientId]);
  if ((result.rows[0] && result.rows[0].n) >= 2) {
    await placeHold(clientId, 30 * 60 * 1000);
    return true;
  }
  return false;
}
function disconnectHeld(clientId, message) {
  for (const sock of io.sockets.sockets.values()) {
    if (sock.data.clientId === clientId) {
      sock.emit("moderation-warning", message);
      sock.disconnect(true);
    }
  }
}
async function handleNsfwLocalViolation(socket, raw) {
  try {
    const evidence = sanitizeNsfwPayload(raw);
    if (!evidence) return { ignored: true };
    const clientId = socket.data.clientId;
    if (!clientId) return { ignored: true };
    if (rateLimited(nsfwLocalTimes, clientId, 3, 60 * 60 * 1000)) return { limited: true };
    await placeHold(clientId, 24 * 60 * 60 * 1000);
    await noteIpClient(socket, clientId);
    await rememberReport({
      reason: "NSFW auto-detection (local)", reporter: "system", reported: clientId,
      reportedClientId: clientId, reporterClientId: clientId, description: evidence.description, status: "pending"
    });
    socket.emit("moderation-warning", holdMessage());
    socket.disconnect(true);
    console.log("NSFW_LOCAL_HOLD");
    return { hold: true, status: "pending" };
  } catch (error) {
    logSafe("NSFW_LOCAL_ERROR", error);
    return { error: true };
  }
}
async function handleNsfwRemoteReport(socket, raw) {
  try {
    const evidence = sanitizeNsfwPayload(raw);
    if (!evidence) return { ignored: true };
    const partner = partners.get(socket.id);
    if (!partner) return { ignored: true };
    const other = io.sockets.sockets.get(partner);
    const reporterId = socket.data.clientId;
    const reportedId = other && other.data.clientId;
    if (!reporterId || !reportedId || reporterId === reportedId) return { ignored: true };
    const started = chatStarts.get(pairKey(socket.id, partner)) || 0;
    if (!started || Date.now() - started < 5000) return { ignored: true, reason: "too-soon" };
    if (rateLimited(nsfwRemoteTimes, reporterId, 6, 10 * 60 * 1000)) return { limited: true };
    noteReporterSpread(reporterId, reportedId, Date.now());
    await rememberReport({
      reason: "NSFW auto-detection (remote)", reporter: reporterId, reported: reportedId,
      reportedClientId: reportedId, reporterClientId: reporterId, description: evidence.description, status: "pending"
    });
    const decision = evaluateRemoteReports(reportedId, reporterId, evidence.confidence, Date.now());
    if (decision.hold) {
      await placeHold(reportedId, 24 * 60 * 60 * 1000);
      await noteIpClient(other, reportedId);
      disconnectHeld(reportedId, holdMessage());
      console.log("NSFW_REMOTE_HOLD", { reporters: decision.reporters });
    } else {
      console.log("NSFW_REMOTE_PENDING");
    }
    return { saved: true, status: "pending", hold: decision.hold };
  } catch (error) {
    logSafe("NSFW_REMOTE_ERROR", error);
    return { error: true };
  }
}
function eligible(a, b) {
  if (!a.data.clientId || !b.data.clientId) return false;
  if ((bannedIds.get(a.data.clientId) || 0) > Date.now() || (bannedIds.get(b.data.clientId) || 0) > Date.now()) return false;
  const key = pairKey(a.data.clientId, b.data.clientId);
  return !blockedPairs.has(key) &&
    !(a.data.blocked || []).includes(b.data.clientId) &&
    !(b.data.blocked || []).includes(a.data.clientId);
}


function removeWaiting(id) {
  let index = waiting.indexOf(id);

  while (index !== -1) {
    waiting.splice(index, 1);
    index = waiting.indexOf(id);
  }
}

function findPartner(socket) {
  if (!socket.data.ready || partners.has(socket.id)) {
    return;
  }

  removeWaiting(socket.id);

  const deferred = [];
  while (waiting.length > 0) {
    const otherId = waiting.shift();
    const other = io.sockets.sockets.get(otherId);

    if (
      !other ||
      !other.data.ready ||
      otherId === socket.id ||
      partners.has(otherId)
    ) {
      continue;
    }

    if (!eligible(socket, other)) {
      // Diagnose blocked matches without logging persistent browser IDs.
      const a = socket.data.clientId, b = other.data.clientId;
      const reason = !a || !b ? "missing-identity" :
        ((bannedIds.get(a) || 0) > Date.now() || (bannedIds.get(b) || 0) > Date.now()) ? "banned" :
        blockedPairs.has(pairKey(a, b)) ? "persistent-block" :
        (socket.data.blocked || []).includes(b) || (other.data.blocked || []).includes(a) ? "browser-block" : "other";
      console.info("MATCH_INELIGIBLE", { reason, socket: socket.id, other: otherId });
      deferred.push(otherId);
      continue;
    }
    waiting.push(...deferred);
    partners.set(socket.id, otherId);
    partners.set(otherId, socket.id);
    monitor.matches++;
    const started = Date.now();
    const chatKey = pairKey(socket.id, otherId);
    chatStarts.set(chatKey, started);
    const session = { id: crypto.randomUUID(), started, a: socket.data.clientId, b: other.data.clientId };
    analyticsSessions.set(chatKey, session);
    persistAnalytics(`INSERT INTO analytics_chats(id, started_at, client_a, client_b)
      VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`,
      [session.id, new Date(started), session.a, session.b]);

    socket.emit("matched", {
      partnerId: otherId,
      initiator: true
    });

    other.emit("matched", {
      partnerId: socket.id,
      initiator: false
    });
    if(other.data.customBadge)socket.emit("galli-custom-badge-peer",{data:other.data.customBadge});
    else socket.emit("galli-badge-peer", {team: other.data.supporterTeam || ""});
    if(socket.data.customBadge)other.emit("galli-custom-badge-peer",{data:socket.data.customBadge});
    else other.emit("galli-badge-peer", {team: socket.data.supporterTeam || ""});

    recentPartners.set(socket.id, { id: otherId, at: Date.now() });
    recentPartners.set(otherId, { id: socket.id, at: Date.now() });
    console.log("Matched:", socket.id, otherId);
    return;
  }

  waiting.push(...deferred);
  waiting.push(socket.id);
  console.info("MATCH_WAITING", { socket: socket.id, waitingCount: waiting.length, identified: !!socket.data.clientId });
  socket.emit("waiting");
}

function leavePartner(socket) {
  removeWaiting(socket.id);
  icePaths.delete(socket.id);

  const otherId = partners.get(socket.id);

  if (!otherId) return;

  icePaths.delete(otherId);
  closeChatTimer(socket.id, otherId);
  clearGame(socket);
  partners.delete(socket.id);
  partners.delete(otherId);
  previousBySocket.set(socket.id,{otherId,expires:Date.now()+120000});
  previousBySocket.set(otherId,{otherId:socket.id,expires:Date.now()+120000});
  reconnectRequests.delete(socket.id);reconnectRequests.delete(otherId);

  const other = io.sockets.sockets.get(otherId);

  if (other) {
    other.emit("partner-left");

    if (other.data.ready) {
      findPartner(other);
    }
  }
}

// Handle user connections
io.on("connection", (socket) => {
  monitor.connections++;
  console.log("User connected:", socket.id);
  socket.data.owner=false;
  socket.data.proVerified=false; // Paid subscription validation is not yet implemented.
  socket.emit("galli-pro-preview-status",{enabled:false});
  socket.on('galli-owner-auth',(payload)=>{const {ticket}=asObject(payload);socket.data.owner=validateOwnerTicket(ticket);socket.emit('galli-owner-status',{unlocked:socket.data.owner});});
  socket.on('galli-pro-check',()=>{void sendProStatus(socket);});
  socket.on('galli-pro-submit-payment',(payload)=>{
    const clientId=socket.data.clientId;
    if(!clientId){socket.emit('galli-pro-payment-result',{ok:false,error:'Please wait a moment and try again.'});return;}
    if(rateLimited(proSubmitTimes,clientId,5,3600000)){socket.emit('galli-pro-payment-result',{ok:false,error:'Too many attempts. Please try again later.'});return;}
    const {txnRef}=asObject(payload);
    const ref=typeof txnRef==='string'?txnRef.trim():'';
    const key=ref.toUpperCase().replace(/[^A-Z0-9]/g,'');
    if(!/^[A-Za-z0-9 _\-\/.]{6,40}$/.test(ref)||key.length<6){socket.emit('galli-pro-payment-result',{ok:false,error:'Enter the transaction ID shown on your payment receipt (6 to 40 letters or numbers).'});return;}
    void (async()=>{
      try{
        await pool.query("INSERT INTO galli_pro_payments (client_id, txn_ref, txn_key, amount_npr) VALUES ($1,$2,$3,$4)",[clientId,ref,key,PRO_PRICE_NPR]);
        console.log("PRO_PAYMENT_SUBMITTED",JSON.stringify({clientId,key}));
        socket.emit('galli-pro-payment-result',{ok:true});
        void sendProStatus(socket);
      }catch(e){
        if(e&&e.code==='23505')socket.emit('galli-pro-payment-result',{ok:false,error:'That transaction ID was already submitted. If this is a mistake, email contact@onlinegalli.com.'});
        else{console.error('PRO_SUBMIT_DB_ERROR',e);socket.emit('galli-pro-payment-result',{ok:false,error:'Something went wrong. Please try again.'});}
      }
    })();
  });

  socket.data.ready = false;
  socket.data.clientId = null;
  socket.data.blocked = [];
  socket.data.supporterTeam = "";
  socket.on("identify", (payload) => {
    const { clientId, blocked } = asObject(payload);
    if (typeof clientId !== "string" || !idPattern.test(clientId)) return;
    if ((bannedIds.get(clientId) || 0) > Date.now()) { socket.emit("moderation-warning", holdMessage()); socket.disconnect(true); return; }
    if (socket.data.clientId !== clientId) recordVisitor(clientId);
    socket.data.clientId = clientId;
    socket.data.blocked = Array.isArray(blocked)
      ? blocked.filter(x => typeof x === "string" && idPattern.test(x)).slice(0, 300)
      : [];
    void sendProStatus(socket);
    void (async () => {
      try {
        if (await ipEvasionHold(socket, clientId)) {
          socket.emit("moderation-warning", "Access is on a short hold because this network was linked to repeated safety holds. This can affect shared connections and lasts 30 minutes.");
          socket.disconnect(true);
        }
      } catch (error) { logSafe("IP_HOLD_CHECK", error); }
    })();
    // If a request arrived before identification, retry matchmaking now.
    if (socket.data.ready && !partners.has(socket.id)) findPartner(socket);
  });

  socket.on('galli-ice-path', (payload) => {
    const { path } = asObject(payload);
    if (!['p2p', 'turn', 'unknown'].includes(path)) return;
    const partner = partners.get(socket.id);
    if (!partner) return;
    if (path === 'unknown') icePaths.delete(socket.id);
    else icePaths.set(socket.id, { id: socket.id, partner, path, at: Date.now() });
  });

  socket.on("report-user", (payload, ack) => {
    const { reason, description } = asObject(payload);
    const reply = typeof ack === "function" ? ack : () => {};
    const recent = recentPartners.get(socket.id);
    if (!recent || Date.now() - recent.at > 120000 || !allowedReasons.has(reason)) {
      return reply({ ok: false, error: "No recent partner or invalid reason." });
    }
    if (rateLimited(reportTimes, socket.id, 3, 3600000)) {
      return reply({ ok: false, error: "Report limit reached. Please try later." });
    }
    const target = io.sockets.sockets.get(recent.id);
    const cleanDescription = typeof description === "string" ? description.trim().slice(0, 500) : "";
    const report = { time: new Date().toISOString(), reason, reporter: socket.id, reporterClientId: socket.data.clientId, reported: recent.id, reportedClientId: target?.data.clientId || null, description: cleanDescription, status: "pending" };
    pool.query(`INSERT INTO moderation_reports (time, reason, reporter, reported, reported_client_id, reporter_client_id, description, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [report.time, report.reason, report.reporter, report.reported, report.reportedClientId, report.reporterClientId, report.description, report.status])
      .then(result => {
        report.id = String(result.rows[0].id);
        reports.push(report);
        if (reports.length > 500) reports.shift();
        console.log("MODERATION_REPORT", JSON.stringify(report));
        reply({ ok: true });
      }).catch(error => { console.error("REPORT_DB_ERROR", error); reply({ ok: false, error: "Could not save report. Try again." }); });
  });

  socket.on("block-user", (payload, ack) => {
    const { targetId } = asObject(payload);
    const reply = typeof ack === "function" ? ack : () => {};
    const recent = recentPartners.get(socket.id);
    if (!recent || recent.id !== targetId || Date.now() - recent.at > 120000) {
      return reply({ ok: false });
    }
    const other = io.sockets.sockets.get(targetId);
    if (!other || !socket.data.clientId || !other.data.clientId) return reply({ ok: false });
    const key = pairKey(socket.data.clientId, other.data.clientId);
    pool.query(`INSERT INTO moderation_blocks (pair_key) VALUES ($1) ON CONFLICT DO NOTHING`, [key])
      .then(() => {
        blockedPairs.add(key);
        socket.data.blocked.push(other.data.clientId);
        reply({ ok: true, blockedId: other.data.clientId });
        leavePartner(socket);
        if (socket.data.ready) findPartner(socket);
      }).catch(error => { console.error("BLOCK_DB_ERROR", error); reply({ ok: false }); });
  });

  socket.on("find-partner", () => {
    if (!socket.data.clientId) {
      console.warn("MATCH_WAITING_FOR_IDENTIFY", { socket: socket.id });
      socket.data.ready = true;
      return;
    }
    if ((bannedIds.get(socket.data.clientId) || 0) > Date.now()) {
      socket.emit("moderation-warning", "Access temporarily restricted.");
      return;
    }
    socket.data.ready = true;
    findPartner(socket);
  });

  socket.on("next", () => {
    if (rateLimited(skipTimes, socket.id, 25, 60000)) {
      socket.emit("moderation-warning", "Too many skips. Please wait a minute.");
      return;
    }
    leavePartner(socket);
    socket.data.ready = true;
    findPartner(socket);
  });

  socket.on("stop", () => {
    socket.data.ready = false;
    leavePartner(socket);
  });


  // One-click Previous: immediately reconnect if the former partner is still available.
  // Never require a reciprocal button press, and never interrupt the former partner's new chat.
  socket.on('galli-previous-request',()=>{
    if(!hasPro(socket)){socket.emit('galli-pro-required',{feature:'Previous'});return;}
    const prev=previousBySocket.get(socket.id);
    if(!prev || prev.expires<Date.now()){
      socket.emit('galli-previous-status','Previous partner is no longer available.');return;
    }
    const other=io.sockets.sockets.get(prev.otherId);
    if(!other || !other.connected || !socket.data.ready || !other.data.ready ||
       partners.has(other.id) || !eligible(socket,other)){
      socket.emit('galli-previous-status','Previous partner is unavailable.');return;
    }
    // The requesting user may already have been matched by Next Corner.
    // Release that new chat, but retain the originally requested previous partner.
    if(partners.has(socket.id)) leavePartner(socket);
    if(!socket.connected || !other.connected || partners.has(socket.id) ||
       partners.has(other.id) || !eligible(socket,other)){
      socket.emit('galli-previous-status','Previous partner is unavailable.');return;
    }
    removeWaiting(socket.id);removeWaiting(other.id);
    partners.set(socket.id,other.id);partners.set(other.id,socket.id);
    const started=Date.now(),chatKey=pairKey(socket.id,other.id);
    chatStarts.set(chatKey,started);monitor.matches++;
    const session={id:crypto.randomUUID(),started,a:socket.data.clientId,b:other.data.clientId};
    analyticsSessions.set(chatKey,session);
    persistAnalytics(`INSERT INTO analytics_chats(id, started_at, client_a, client_b) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`,
      [session.id,new Date(started),session.a,session.b]);
    socket.emit('matched',{partnerId:other.id,initiator:true});
    other.emit('matched',{partnerId:socket.id,initiator:false});
    if(other.data.customBadge)socket.emit('galli-custom-badge-peer',{data:other.data.customBadge});
    else socket.emit('galli-badge-peer',{team:other.data.supporterTeam||''});
    if(socket.data.customBadge)other.emit('galli-custom-badge-peer',{data:socket.data.customBadge});
    else other.emit('galli-badge-peer',{team:socket.data.supporterTeam||''});
    previousBySocket.delete(socket.id);previousBySocket.delete(other.id);
    reconnectRequests.delete(socket.id);reconnectRequests.delete(other.id);
    socket.emit('galli-previous-status','Reconnected to previous partner.');
  });
  socket.on("galli-game-invite", (payload) => {
    const _p = asObject(payload);
    const type = typeof _p.type === "string" ? _p.type : "ttt";
    if(!["ttt","rps","wyr","ludo","snakes","spin","draw","connect4","hangman"].includes(type))return;
    if(['ludo','snakes'].includes(type)&&!hasPro(socket)){
      socket.emit('galli-pro-required',{feature:type==='ludo'?'Ludo':'Snakes & Ladders'});return;
    }
    const p=gamePair(socket);
    if(!p) return;
    const old=games.get(p.key);
    if(old) return;
    games.set(p.key,{status:"pending",type,inviter:socket.id,invitee:p.other});
    io.to(p.other).emit("galli-game-invite",{type});
    socket.emit("galli-game-pending");
  });
  socket.on("galli-game-response", (payload) => {
    const {accept} = asObject(payload);
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);
    if(!g||g.status!=="pending"||g.invitee!==socket.id)return;
    if(accept!==true) {
      games.delete(p.key);
      io.to(g.inviter).emit("galli-game-declined");
      return;
    }
    g.status="playing";
    if(["ludo","snakes"].includes(g.type)){beginBoardGame(p.key,g);return;}
    if(["spin","draw","connect4","hangman"].includes(g.type)){ogNewFreeGame(g);ogEmitFreeGame(g);return;}
    if(g.type!=="ttt"){
      g.choices={};g.round=0;g.questionIndex=0;
      sendExtraGameState(p.key,g);
      return;
    }
    g.status="playing";g.board=Array(9).fill(null);g.turn="X";g.players={[g.inviter]:"X",[g.invitee]:"O"};g.winner=null;g.draw=false;
    io.to(g.inviter).emit("galli-game-state",{board:g.board,turn:g.turn,you:"X",winner:null,draw:false});
    socket.emit("galli-game-state",{board:g.board,turn:g.turn,you:"O",winner:null,draw:false});
  });
  socket.on("galli-game-play-again", () => {
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);
    // A replay is allowed only after the current match has finished.
    if(!g || g.status!=="playing")return;
    if(["ludo","snakes"].includes(g.type)){if(g.finished)beginBoardGame(p.key,g);return;}
    if(["spin","draw","connect4","hangman"].includes(g.type)){if(g.finished||g.type==="spin"){ogNewFreeGame(g);ogEmitFreeGame(g);}return;}
    if(g.type==="ttt" ? (!g.winner && !g.draw) : Object.keys(g.choices||{}).length!==2)return;
    if(g.type!=="ttt"){
      g.choices={};g.round=(g.round||0)+1;
      if(g.type==="wyr")g.questionIndex=(g.questionIndex+1)%wouldRatherQuestions.length;
      sendExtraGameState(p.key,g);return;
    }
    g.board=Array(9).fill(null);g.turn="X";g.winner=null;g.draw=false;
    for(const id of [socket.id,p.other]) {
      io.to(id).emit("galli-game-state",{board:g.board,turn:g.turn,you:g.players[id],winner:null,draw:false});
    }
  });
  socket.on('galli-free-action',(payload)=>{
    const action=asObject(payload);
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);if(!g||g.status!=='playing'||!['spin','draw','connect4','hangman'].includes(g.type)||g.finished)return;
    const me=socket.id===g.inviter?0:1;
    if(g.type==='connect4'){
      if(g.turn!==me||!Number.isInteger(action.column)||action.column<0||action.column>6)return;
      let r=5;while(r>=0&&g.board[r*7+action.column]!==null)r--;if(r<0)return;
      g.board[r*7+action.column]=me;
      const win=()=>{for(let y=0;y<6;y++)for(let x=0;x<7;x++)for(const [dy,dx] of [[0,1],[1,0],[1,1],[1,-1]]){
        if(Array.from({length:4},(_,k)=>[y+k*dy,x+k*dx]).every(([a,b])=>a>=0&&a<6&&b>=0&&b<7&&g.board[a*7+b]===me))return true;
      }return false;};
      if(win()){g.finished=true;g.winner=me;}else if(g.board.every(x=>x!==null)){g.finished=true;}else g.turn=1-me;
    }else if(g.type==='hangman'){
      if(g.turn!==me||typeof action.letter!=='string'||!/^[A-Z]$/.test(action.letter)||g.used.includes(action.letter))return;
      g.used.push(action.letter);if(!g.word.includes(action.letter))g.wrong++;
      if(g.word.split('').every(ch=>g.used.includes(ch))){g.finished=true;g.winner=me;}
      else if(g.wrong>=6){g.finished=true;g.winner=null;}else g.turn=1-me;
    }else if(g.type==='spin'){
      if(g.turn!==me||action.spin!==true)return;g.result=ogSpinTasks[crypto.randomInt(ogSpinTasks.length)];g.turn=1-me;
    }else if(g.type==='draw'){
      if(me===g.drawer&&Array.isArray(action.stroke)&&action.stroke.length===4&&action.stroke.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)){
        if(g.strokes.length>=3500)return;g.strokes.push(action.stroke);io.to(g.drawer===0?g.invitee:g.inviter).emit('galli-draw-stroke',action.stroke);return;
      }else if(me!==g.drawer&&typeof action.guess==='string'){const guess=action.guess.trim().toLowerCase().slice(0,30);if(!guess)return;const correct=guess===g.word;socket.emit('galli-draw-guess-feedback',{correct,guess});if(correct){g.finished=true;g.winner=me;}else return;}
      else return;
    }
    ogEmitFreeGame(g);
  });
  socket.on("galli-game-move", (payload) => {
    const {index} = asObject(payload);
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);
    if(!g||g.type!=="ttt"||g.status!=="playing"||!Number.isInteger(index)||index<0||index>8||g.board[index]||g.winner||g.draw||g.players[socket.id]!==g.turn)return;
    g.board[index]=g.turn;
    if(winningLines.some(line=>line.every(i=>g.board[i]===g.turn)))g.winner=g.turn;
    else if(g.board.every(Boolean))g.draw=true;
    else g.turn=g.turn==="X"?"O":"X";
    for(const id of [socket.id,p.other])io.to(id).emit("galli-game-state",{board:g.board,turn:g.turn,you:g.players[id],winner:g.winner,draw:g.draw});
  });
  socket.on('galli-board-roll',(payload)=>{
    const {token} = asObject(payload);
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);if(!g||!['ludo','snakes'].includes(g.type)||g.status!=='playing'||g.finished)return;
    const player=socket.id===g.inviter?0:1;
    if(player!==g.turn)return; // Both invited participants may play after an authorized Pro invitation.
    const roll=require('crypto').randomInt(1,7);g.lastRoll=roll;
    if(g.type==='snakes'){
      const target=g.positions[player]+roll;
      if(target<=100)g.positions[player]=snakesLadders[target]||target;
      if(g.positions[player]===100){g.finished=true;g.winner=player;}
    }else{
      if(!Number.isInteger(token)||token<0||token>3)return;
      const current=g.tokens[player][token];
      if(current===57)return;
      if(current===0 && roll!==6){g.turn=1-player;emitBoardGame(p.key,g);return;}
      if(current===57)return;
      const next=current===0?1:current+roll;
      if(current+roll>57 && current!==0)return;
      g.tokens[player][token]=next;
      // Capture an opposing token on the shared 52-square track (not in home lanes).
      if(next>=1&&next<=51){const square=((player===0?26:0)+next-1)%52;
       g.tokens[1-player]=g.tokens[1-player].map(pos=>pos>=1&&pos<=51&&(((1-player===0?26:0)+pos-1)%52)===square?0:pos);
      }
      if(g.tokens[player].every(x=>x===57)){g.finished=true;g.winner=player;}
    }
    if(!g.finished && roll!==6)g.turn=1-player;
    emitBoardGame(p.key,g);
  });
  socket.on("galli-extra-game-choice", (payload) => {
    const {choice} = asObject(payload);
    const p=gamePair(socket);if(!p)return;
    const g=games.get(p.key);
    if(!g||g.status!=="playing"||!["rps","wyr"].includes(g.type)||Object.hasOwn(g.choices,socket.id))return;
    if(g.type==="rps" && !["rock","paper","scissors"].includes(choice))return;
    if(g.type==="wyr" && ![0,1].includes(choice))return;
    g.choices[socket.id]=choice;
    sendExtraGameState(p.key,g);
  });
  socket.on("galli-game-close", () => {
    const p=gamePair(socket);if(!p)return;
    games.delete(p.key);io.to(p.other).emit("galli-game-ended");
  });
  socket.on("galli-text", (payload) => {
    const {message} = asObject(payload);
    const p=gamePair(socket);
    if(!p || typeof message!=="string")return;
    const clean=message.trim();
    if(!clean || clean.length>500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(clean))return;
    if(rateLimited(textTimes,socket.id,12,10000)){
      socket.emit("galli-text-warning", "Please slow down before sending more messages.");return;
    }
    io.to(p.other).emit("galli-text", {message:clean});
    socket.emit("galli-text-sent", {message:clean});
  });
  socket.on("galli-badge-select", (payload) => {
    const {team} = asObject(payload);
    if(typeof team!=="string" || !supporterTeams.has(team))return;
    socket.data.supporterTeam=team;
    socket.data.customBadge=null;
    const p=gamePair(socket);
    if(p)io.to(p.other).emit("galli-badge-peer",{team});
  });
  socket.on("galli-custom-badge",(payload)=>{
    const {data} = asObject(payload);
    // Custom uploads are Pro-only until a verified subscription entitlement system exists.
    if(!hasPro(socket)){socket.emit("galli-pro-required",{feature:"custom-badge"});return;}
    // Only small PNG data URLs; never write uploaded content to disk.
    if(typeof data!=="string"||!/^data:image\/png;base64,[A-Za-z0-9+/=]{1,65000}$/.test(data))return;
    if(rateLimited(reactionTimes,socket.id,4,60000))return;
    socket.data.customBadge=data;
    socket.data.supporterTeam="";
    const p=gamePair(socket);
    if(p)io.to(p.other).emit("galli-custom-badge-peer",{data});
  });
  socket.on("galli-reaction", (payload) => {
    const {emoji} = asObject(payload);
    const p=gamePair(socket);
    if(!p||!positiveReactions.has(emoji)||rateLimited(reactionTimes,socket.id,6,10000))return;
    io.to(p.other).emit("galli-reaction",{emoji});
  });

  // Forward WebRTC messages between matched users
  socket.on("signal", (message) => {
    if (!message || typeof message !== "object") return;

    const { to, data } = message;

    if (partners.get(socket.id) !== to) return;

    io.to(to).emit("signal", {
      from: socket.id,
      data
    });
  });

  socket.on("nsfw-local-violation", (payload) => { void handleNsfwLocalViolation(socket, payload); });
  socket.on("nsfw-remote-report", (payload) => { void handleNsfwRemoteReport(socket, payload); });


  // Virtual gift sending
  socket.on("galli-send-gift", (raw) => { void (async () => {
    const data = asObject(raw);
    const senderId = socket.data.clientId;
    if (!senderId || typeof data.giftId !== "string") return;
    const partner = partners.get(socket.id);
    if (!partner) return;
    const other = io.sockets.sockets.get(partner);
    if (!other || !other.data.clientId || other.data.clientId === senderId) return;
    const recipientId = other.data.clientId;
    // Rate limit
    if (rateLimited(reactionTimes, socket.id, 3, 10000)) return;
    try {
      const giftRes = await pool.query("SELECT price, name, emoji FROM galli_gifts WHERE id = $1", [data.giftId]);
      if (!giftRes.rows.length) return;
      const gift = giftRes.rows[0];
      const price = gift.price;
      // Atomic deduction
      const walletRes = await pool.query(
        "UPDATE galli_wallets SET balance = balance - $1, updated_at = NOW() WHERE client_id = $2 AND balance >= $1 RETURNING balance",
        [price, senderId]
      );
      if (!walletRes.rows.length) {
        socket.emit("galli-gift-error", { error: "Insufficient coins" });
        return;
      }
      await pool.query(
        "INSERT INTO galli_gift_transactions (sender_id, recipient_id, gift_id, price) VALUES ($1, $2, $3, $4)",
        [senderId, recipientId, data.giftId, price]
      );
      await pool.query(
        "INSERT INTO galli_coin_transactions (client_id, amount, reason) VALUES ($1, $2, $3)",
        [senderId, -price, "gift:" + data.giftId]
      );
      const payload = { giftId: data.giftId, name: gift.name, emoji: gift.emoji, from: "Stranger" };
      socket.emit("galli-gift-sent", { ...payload, balance: walletRes.rows[0].balance });
      other.emit("galli-gift-received", payload);
      console.log("GIFT_SENT", data.giftId);
    } catch (e) {
      console.error("GIFT_ERROR", e.message);
      socket.emit("galli-gift-error", { error: "Failed to send gift" });
    }
  })(); });

  socket.on("galli-get-balance", () => { void (async () => {
    const clientId = socket.data.clientId;
    if (!clientId) return;
    try {
      let res = await pool.query("SELECT balance FROM galli_wallets WHERE client_id = $1", [clientId]);
      if (!res.rows.length) {
        await pool.query("INSERT INTO galli_wallets (client_id, balance) VALUES ($1, 100) ON CONFLICT DO NOTHING", [clientId]);
        res = await pool.query("SELECT balance FROM galli_wallets WHERE client_id = $1", [clientId]);
      }
      socket.emit("galli-balance", { balance: res.rows[0]?.balance || 0 });
    } catch (e) { console.error("BALANCE_ERROR", e.message); }
  })(); });


  socket.on("galli-sticker-state", (payload) => {
    const data = asObject(payload);
    const partner = partners.get(socket.id);
    if (!partner) return;
    io.to(partner).emit("galli-sticker-state", data);
  });

  socket.on("disconnect", () => {
    socket.data.ready = false;
    leavePartner(socket);
    removeWaiting(socket.id);
    recentPartners.delete(socket.id);
    icePaths.delete(socket.id);
    reportTimes.delete(socket.id);
    skipTimes.delete(socket.id);
    reactionTimes.delete(socket.id);
    textTimes.delete(socket.id);

    console.log("User disconnected:", socket.id);
  });
});


 // Start server
const PORT = process.env.PORT || 8000;

if (require.main === module && !unitTest) {
initializeDatabase().then(() => {
  server.listen(PORT, "0.0.0.0", () => {
    console.log("RandomChat server running with PostgreSQL on port", PORT);
  });
}).catch(error => {
  console.error("DATABASE_STARTUP_ERROR", error);
  process.exit(1);
});
}

module.exports = {
  asObject, sanitizeNsfwPayload, evaluateRemoteReports, rateLimited,
  handleNsfwLocalViolation, handleNsfwRemoteReport, holdMessage,
  _test: { partners, bannedIds, chatStarts, reports, pairKey, nsfwRemoteHits, nsfwRemoteTimes, nsfwLocalTimes, io, setQuery(fn) { dbQuery = fn; } }
};
