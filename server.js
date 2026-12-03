const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = __dirname;
const dataFile = path.join(root, "serenia_data.json");
const port = Number(process.env.PORT || 3000);
const maxBodySize = 1024 * 1024;
const sessionLifetime = 12 * 60 * 60 * 1000;
const accounts = {
  guru: { password: process.env.SERENIA_GURU_PASSWORD || "guru123", role: "guru", name: "Guru Kelas" },
  bendahara: { password: process.env.SERENIA_BENDAHARA_PASSWORD || "kas123", role: "bendahara", name: "Bendahara" },
  murid: { password: process.env.SERENIA_MURID_PASSWORD || "murid123", role: "murid", name: "Siswa" }
};
const sessions = new Map();
let writeQueue = Promise.resolve();
const contentTypes = { ".html": "text/html; charset=utf-8" };

function emptyState() {
  return { tasks: [], cash: [], legacyImported: false };
}

function makeId() {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
}

async function loadState() {
  try {
    const saved = JSON.parse(await fs.promises.readFile(dataFile, "utf8"));
    if (!saved || typeof saved !== "object" || !Array.isArray(saved.tasks) || !Array.isArray(saved.cash)) {
      throw new Error("Format data kelas tidak valid.");
    }
    return {
      tasks: saved.tasks,
      cash: saved.cash,
      legacyImported: saved.legacyImported === true
    };
  } catch (error) {
    if (error.code === "ENOENT") return emptyState();
    throw error;
  }
}

async function saveState(state) {
  const tempFile = `${dataFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.promises.writeFile(tempFile, JSON.stringify(state, null, 2), "utf8");
    await fs.promises.rename(tempFile, dataFile);
  } catch (error) {
    await fs.promises.unlink(tempFile).catch(() => {});
    throw error;
  }
}

function updateState(update) {
  const operation = writeQueue.then(async () => {
    const state = await loadState();
    const result = await update(state);
    await saveState(state);
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

async function readState() {
  await writeQueue;
  return loadState();
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBodySize) {
        tooLarge = true;
        reject(Object.assign(new Error("Data permintaan terlalu besar."), { status: 413 }));
      } else {
        chunks.push(chunk);
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw new Error("Data permintaan harus berupa objek.");
        }
        resolve(value);
      } catch (error) {
        reject(Object.assign(new Error("Format data permintaan tidak valid."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function getSession(req) {
  const authorization = req.headers.authorization || "";
  const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const session = sessions.get(match[1]);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(match[1]);
    return null;
  }
  return session;
}

function requireSession(req, res) {
  const session = getSession(req);
  if (!session) sendJson(res, 401, { error: "Sesi berakhir. Silakan masuk kembali." });
  return session;
}

function requireRole(session, roles, res) {
  if (!roles.includes(session.role)) {
    sendJson(res, 403, { error: "Akun ini tidak memiliki izin untuk tindakan tersebut." });
    return false;
  }
  return true;
}

function validateText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw Object.assign(new Error(`${label} wajib diisi dan maksimal ${maxLength} karakter.`), { status: 400 });
  }
  return value.trim();
}

function validateDate(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw Object.assign(new Error(`${label} tidak valid.`), { status: 400 });
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw Object.assign(new Error(`${label} tidak valid.`), { status: 400 });
  }
  return value;
}

function validateAmount(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw Object.assign(new Error("Jumlah transaksi harus berupa angka bulat positif."), { status: 400 });
  }
  return value;
}

function normalizeLegacyTasks(items) {
  if (!Array.isArray(items)) throw Object.assign(new Error("Data tugas lama tidak valid."), { status: 400 });
  return items.slice(0, 1000).map(item => {
    const title = validateText(item.title, "Nama tugas", 160);
    let deadline = "";
    if (item.deadline) deadline = validateDate(item.deadline, "Deadline");
    return {
      id: makeId(),
      title,
      done: item.done === true,
      date: typeof item.date === "string" ? item.date.slice(0, 40) : "",
      deadline
    };
  });
}

function normalizeLegacyCash(items) {
  if (!Array.isArray(items)) throw Object.assign(new Error("Data kas lama tidak valid."), { status: 400 });
  return items.slice(0, 2000).map(item => {
    if (item.type !== "income" && item.type !== "expense") {
      throw Object.assign(new Error("Jenis transaksi lama tidak valid."), { status: 400 });
    }
    return {
      id: makeId(),
      desc: validateText(item.desc, "Keterangan transaksi", 160),
      type: item.type,
      amount: validateAmount(Number(item.amount)),
      date: validateDate(item.date, "Tanggal transaksi")
    };
  });
}

function cashSummary(cash) {
  const income = cash.filter(item => item.type === "income").reduce((sum, item) => sum + item.amount, 0);
  const expense = cash.filter(item => item.type === "expense").reduce((sum, item) => sum + item.amount, 0);
  return { income, expense, balance: income - expense };
}

async function handleApi(req, res, url) {
  if (url.pathname === "/api/login" && req.method === "POST") {
    const body = await readJson(req);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const account = accounts[username];
    if (!account || body.password !== account.password) {
      sendJson(res, 401, { error: "Nama pengguna atau kata sandi salah." });
      return;
    }
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, {
      role: account.role,
      name: account.name,
      expiresAt: Date.now() + sessionLifetime
    });
    sendJson(res, 200, { token, role: account.role, name: account.name });
    return;
  }

  const session = requireSession(req, res);
  if (!session) return;

  if (url.pathname === "/api/logout" && req.method === "POST") {
    const token = (req.headers.authorization || "").slice("Bearer ".length);
    sessions.delete(token);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === "/api/state" && req.method === "GET") {
    const state = await readState();
    const summary = cashSummary(state.cash);
    sendJson(res, 200, {
      tasks: state.tasks,
      cash: session.role === "murid" ? [] : state.cash,
      cashSummary: session.role === "murid" ? { balance: summary.balance } : summary,
      role: session.role,
      name: session.name,
      migrationReady: ["guru", "bendahara"].includes(session.role) && !state.legacyImported && state.tasks.length === 0 && state.cash.length === 0
    });
    return;
  }

  if (url.pathname === "/api/migrate-local" && req.method === "POST") {
    if (!requireRole(session, ["guru", "bendahara"], res)) return;
    const body = await readJson(req);
    const importedTasks = normalizeLegacyTasks(body.tasks || []);
    const importedCash = normalizeLegacyCash(body.cash || []);
    const result = await updateState(state => {
      if (!state.legacyImported && state.tasks.length === 0 && state.cash.length === 0) {
        state.tasks = importedTasks;
        state.cash = importedCash;
      }
      state.legacyImported = true;
      return true;
    });
    sendJson(res, 200, { ok: result });
    return;
  }

  if (url.pathname === "/api/tasks" && req.method === "POST") {
    if (!requireRole(session, ["guru"], res)) return;
    const body = await readJson(req);
    const title = validateText(body.title, "Nama tugas", 160);
    const deadline = body.deadline ? validateDate(body.deadline, "Deadline") : "";
    const task = { id: makeId(), title, done: false, date: new Intl.DateTimeFormat("id-ID").format(new Date()), deadline };
    await updateState(state => state.tasks.unshift(task));
    sendJson(res, 201, { task });
    return;
  }

  const taskRoute = url.pathname.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)$/);
  if (taskRoute && req.method === "PATCH") {
    if (!requireRole(session, ["guru"], res)) return;
    const body = await readJson(req);
    if (typeof body.completed !== "boolean" && typeof body.deadline !== "string") {
      sendJson(res, 400, { error: "Perubahan tugas tidak valid." });
      return;
    }
    const task = await updateState(state => {
      const current = state.tasks.find(item => item.id === taskRoute[1]);
      if (!current) return null;
      if (typeof body.completed === "boolean") current.done = body.completed;
      if (typeof body.deadline === "string") current.deadline = body.deadline ? validateDate(body.deadline, "Deadline") : "";
      return current;
    });
    if (!task) sendJson(res, 404, { error: "Tugas tidak ditemukan." });
    else sendJson(res, 200, { task });
    return;
  }

  if (url.pathname === "/api/tasks/completed" && req.method === "DELETE") {
    if (!requireRole(session, ["guru"], res)) return;
    await updateState(state => {
      state.tasks = state.tasks.filter(task => !task.done);
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (taskRoute && req.method === "DELETE") {
    if (!requireRole(session, ["guru"], res)) return;
    const removed = await updateState(state => {
      const count = state.tasks.length;
      state.tasks = state.tasks.filter(task => task.id !== taskRoute[1]);
      return state.tasks.length !== count;
    });
    if (!removed) sendJson(res, 404, { error: "Tugas tidak ditemukan." });
    else sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === "/api/cash" && req.method === "POST") {
    if (!requireRole(session, ["guru", "bendahara"], res)) return;
    const body = await readJson(req);
    if (body.type !== "income" && body.type !== "expense") {
      sendJson(res, 400, { error: "Jenis transaksi tidak valid." });
      return;
    }
    const transaction = {
      id: makeId(),
      desc: validateText(body.desc, "Keterangan transaksi", 160),
      type: body.type,
      amount: validateAmount(Number(body.amount)),
      date: validateDate(body.date, "Tanggal transaksi")
    };
    await updateState(state => state.cash.unshift(transaction));
    sendJson(res, 201, { transaction });
    return;
  }

  const cashRoute = url.pathname.match(/^\/api\/cash\/([A-Za-z0-9_-]+)$/);
  if (cashRoute && req.method === "DELETE") {
    if (!requireRole(session, ["guru", "bendahara"], res)) return;
    const removed = await updateState(state => {
      const count = state.cash.length;
      state.cash = state.cash.filter(item => item.id !== cashRoute[1]);
      return state.cash.length !== count;
    });
    if (!removed) sendJson(res, 404, { error: "Transaksi tidak ditemukan." });
    else sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: "Rute API tidak ditemukan." });
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    sendJson(res, 400, { error: "Alamat permintaan tidak valid." });
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    try {
      await handleApi(req, res, url);
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : "Server gagal memproses data." });
      else res.destroy(error);
      if (!error.status) console.error("API error:", error);
    }
    return;
  }

  if (req.method !== "GET" || (url.pathname !== "/" && url.pathname !== "/index.html")) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    res.end("Halaman tidak ditemukan.");
    return;
  }

  fs.readFile(path.join(root, "index.html"), (error, data) => {
    if (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("index.html tidak dapat dibaca.");
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentTypes[".html"],
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(data);
  });
}

http.createServer(handleRequest).listen(port, "0.0.0.0", () => {
  console.log(`SERENIA berjalan di http://localhost:${port}`);
});
