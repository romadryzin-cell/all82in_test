import express from "express";
import cors from "cors";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { PrismaClient, Role, TournamentStatus } from "@prisma/client";
import path from "node:path";
import { fileURLToPath } from "node:url";

const prisma = new PrismaClient();
const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || true }));
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const JWT_SECRET = process.env.JWT_SECRET || "development-only-change-this-secret";
const ownerIds = new Set((process.env.OWNER_TELEGRAM_IDS || "").split(",").map(x => x.trim()).filter(Boolean));

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()].sort(([a],[b]) => a.localeCompare(b))
    .map(([k,v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const expected = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const a = Buffer.from(expected, "hex"), b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now()/1000 - authDate) > 86400) return null;
  try { return JSON.parse(params.get("user") || "null"); } catch { return null; }
}

async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const session = jwt.verify(token, JWT_SECRET);
    const current = await prisma.user.findUnique({ where: { id: session.sub } });
    if (!current) return res.status(401).json({ error: "Unauthorized" });
    req.session = { ...session, role: current.role, sub: current.id, telegramId: current.telegramId };
    next();
  } catch { res.status(401).json({ error: "Unauthorized" }); }
}
function admin(req, res, next) {
  if (!["OWNER", "ADMIN", "STAFF"].includes(req.session.role)) return res.status(403).json({ error: "Forbidden" });
  next();
}
const safeUser = u => ({ id: u.id, telegramId: u.telegramId, firstName: u.firstName, username: u.username, role: u.role });

app.get("/api/health", (_req,res) => res.json({ ok: true }));
app.post("/api/auth/telegram", async (req,res) => {
  const tgUser = verifyTelegramInitData(req.body?.initData);
  if (!tgUser?.id) return res.status(401).json({ error: "Telegram authorization failed. Open inside Telegram." });
  const telegramId = String(tgUser.id);
  const role = ownerIds.has(telegramId) ? Role.OWNER : Role.USER;
  const user = await prisma.user.upsert({
    where: { telegramId },
    update: { firstName: tgUser.first_name || null, username: tgUser.username || null, ...(role === Role.OWNER ? { role } : {}) },
    create: { telegramId, firstName: tgUser.first_name || null, username: tgUser.username || null, role }
  });
  const token = jwt.sign({ sub: user.id, role: user.role, telegramId }, JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, user: safeUser(user) });
});
app.get("/api/me", auth, async (req,res) => {
  const user = await prisma.user.findUnique({ where: { id: req.session.sub } });
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({ user: safeUser(user) });
});
app.get("/api/tournaments", async (_req,res) => {
  const rows = await prisma.tournament.findMany({
    where: { status: { in: [TournamentStatus.OPEN, TournamentStatus.CLOSED] } },
    orderBy: { startsAt: "asc" },
    include: { _count: { select: { registrations: true } } }
  });
  res.json(rows.map(t => ({ ...t, registered: t._count.registrations, available: Math.max(0, t.capacity - t._count.registrations) })));
});
app.get("/api/my/registrations", auth, async (req,res) => {
  const rows = await prisma.registration.findMany({ where: { userId: req.session.sub }, include: { tournament: true }, orderBy: { createdAt: "desc" } });
  res.json(rows);
});
app.post("/api/tournaments/:id/register", auth, async (req,res) => {
  try {
    const result = await prisma.$transaction(async tx => {
      const t = await tx.tournament.findUnique({ where: { id: req.params.id } });
      if (!t || t.status !== TournamentStatus.OPEN || t.startsAt <= new Date()) throw new Error("REGISTRATION_CLOSED");
      const existing = await tx.registration.findUnique({ where: { userId_tournamentId: { userId: req.session.sub, tournamentId: t.id } } });
      if (existing) throw new Error("ALREADY_REGISTERED");
      const count = await tx.registration.count({ where: { tournamentId: t.id } });
      if (count >= t.capacity) throw new Error("FULL");
      return tx.registration.create({ data: { userId: req.session.sub, tournamentId: t.id } });
    }, { isolationLevel: "Serializable" });
    res.status(201).json(result);
  } catch (e) {
    const msg = e.message;
    const status = msg === "FULL" ? 409 : msg === "ALREADY_REGISTERED" ? 409 : msg === "REGISTRATION_CLOSED" ? 400 : 500;
    res.status(status).json({ error: msg === "FULL" ? "No places left" : msg === "ALREADY_REGISTERED" ? "Already registered" : msg === "REGISTRATION_CLOSED" ? "Registration closed" : "Could not register" });
  }
});
app.delete("/api/tournaments/:id/register", auth, async (req,res) => {
  await prisma.registration.deleteMany({ where: { userId: req.session.sub, tournamentId: req.params.id } });
  res.json({ ok: true });
});
app.post("/api/admin/tournaments", auth, admin, async (req,res) => {
  const { title, description, startsAt, capacity } = req.body || {};
  if (!title || !startsAt || !Number.isInteger(Number(capacity)) || Number(capacity) < 1) return res.status(400).json({ error: "Invalid fields" });
  const t = await prisma.tournament.create({ data: { title, description, startsAt: new Date(startsAt), capacity: Number(capacity) } });
  res.status(201).json(t);
});
app.patch("/api/admin/tournaments/:id", auth, admin, async (req,res) => {
  const allowed = {};
  for (const k of ["title","description","startsAt","capacity","status"]) if (req.body?.[k] !== undefined) allowed[k] = req.body[k];
  if (allowed.startsAt) allowed.startsAt = new Date(allowed.startsAt);
  if (allowed.capacity !== undefined) allowed.capacity = Number(allowed.capacity);
  res.json(await prisma.tournament.update({ where: { id: req.params.id }, data: allowed }));
});
app.get("/api/admin/registrations", auth, admin, async (_req,res) => {
  res.json(await prisma.registration.findMany({ include: { user: true, tournament: true }, orderBy: { createdAt: "desc" } }));
});


app.get("/api/admin/users", auth, admin, async (_req,res) => {
  const rows = await prisma.user.findMany({ orderBy: { createdAt: "desc" } });
  res.json(rows.map(safeUser));
});
app.patch("/api/admin/users/:id/role", auth, admin, async (req,res) => {
  if (req.session.role !== Role.OWNER) return res.status(403).json({ error: "Only the club owner can change roles" });
  const { role } = req.body || {};
  if (!Object.values(Role).includes(role)) return res.status(400).json({ error: "Invalid role" });
  if (req.params.id === req.session.sub && role !== Role.OWNER) return res.status(400).json({ error: "Owner cannot demote their own account here" });
  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.role === Role.OWNER && role !== Role.OWNER) return res.status(400).json({ error: "Transfer ownership through a separate process" });
  const updated = await prisma.user.update({ where: { id: target.id }, data: { role } });
  res.json({ user: safeUser(updated) });
});
app.post("/api/admin/registrations", auth, admin, async (req,res) => {
  const { tournamentId, telegramId } = req.body || {};
  if (!tournamentId || !/^\d+$/.test(String(telegramId || ""))) return res.status(400).json({ error: "Tournament and numeric Telegram ID are required" });
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!tournament || tournament.status !== TournamentStatus.OPEN || tournament.startsAt <= new Date()) return res.status(400).json({ error: "Tournament registration is closed" });
  const user = await prisma.user.findUnique({ where: { telegramId: String(telegramId) } });
  if (!user) return res.status(404).json({ error: "User must open the Mini App once before manual registration" });
  try {
    const result = await prisma.$transaction(async tx => {
      const count = await tx.registration.count({ where: { tournamentId } });
      if (count >= tournament.capacity) throw new Error("FULL");
      return tx.registration.create({ data: { userId: user.id, tournamentId } });
    }, { isolationLevel: "Serializable" });
    res.status(201).json(result);
  } catch (e) {
    res.status(e.message === "FULL" ? 409 : 409).json({ error: e.message === "FULL" ? "No places left" : "Already registered or registration conflict" });
  }
});
app.delete("/api/admin/registrations/:id", auth, admin, async (req,res) => {
  const result = await prisma.registration.deleteMany({ where: { id: req.params.id } });
  if (!result.count) return res.status(404).json({ error: "Registration not found" });
  res.json({ ok: true });
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(__dirname, "../../web/dist");
app.use(express.static(webDist));
app.get("*", (_req,res) => res.sendFile(path.join(webDist, "index.html")));
app.listen(PORT, () => console.log(`ALL82in API listening on ${PORT}`));
