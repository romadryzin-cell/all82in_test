import express from "express";
import cors from "cors";
import helmet from "helmet";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { PrismaClient, Role, TournamentStatus, Prisma } from "@prisma/client";
import path from "node:path";
import { fileURLToPath } from "node:url";

const prisma = new PrismaClient();
const app = express();
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const JWT_SECRET = process.env.JWT_SECRET || "";
const BOOTSTRAP_SECRET = process.env.OWNER_BOOTSTRAP_SECRET || "";
const allowedOrigins = (process.env.CORS_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error("JWT_SECRET must be configured and contain at least 32 characters");
if (process.env.NODE_ENV === "production" && !BOT_TOKEN) {
  throw new Error("Production requires BOT_TOKEN");
}
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
// The web app and API are served from the same Render host. Always allow that
// same-origin traffic, even if CORS_ORIGIN contains an outdated URL. Explicitly
// configured external frontends remain restricted to the allow-list.
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (!origin) return next();
  let sameHost = false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    sameHost = Boolean(requestHost) && originHost === requestHost;
  } catch { /* invalid Origin is rejected below */ }
  if (sameHost) return next();
  if (!allowedOrigins.includes(origin)) return res.status(403).json({ error: "Origin not allowed" });
  return cors({ origin, methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization"] })(req, res, next);
});
app.use(express.json({ limit: "32kb" }));

const authAttempts = new Map();
function rateLimitAuth(req, res, next) {
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  const entry = authAttempts.get(key) || { count: 0, reset: now + 15 * 60 * 1000 };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + 15 * 60 * 1000; }
  entry.count += 1; authAttempts.set(key, entry);
  if (entry.count > 30) return res.status(429).json({ error: "Too many attempts. Try again later." });
  next();
}

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || typeof initData !== "string" || !initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
    params.delete("hash");
    const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
    const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
    const expected = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    const a = Buffer.from(expected, "hex"), b = Buffer.from(hash, "hex");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const authDate = Number(params.get("auth_date") || 0);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(authDate) || authDate > now + 300 || now - authDate > 86400) return null;
    const user = JSON.parse(params.get("user") || "null");
    if (!user || !Number.isSafeInteger(Number(user.id))) return null;
    return user;
  } catch { return null; }
}

async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token || !JWT_SECRET) return res.status(401).json({ error: "Unauthorized" });
    const session = jwt.verify(token, JWT_SECRET);
    const current = await prisma.user.findUnique({ where: { id: session.sub } });
    if (!current) return res.status(401).json({ error: "Unauthorized" });
    if (session.adminSessionId) {
      const adminSession = await prisma.adminSession.findUnique({ where: { id: session.adminSessionId } });
      if (!adminSession || adminSession.userId !== current.id || adminSession.revokedAt || adminSession.expiresAt <= new Date())
        return res.status(401).json({ error: "Administrative session expired" });
    }
    req.session = { ...session, role: current.role, sub: current.id, telegramId: current.telegramId };
    next();
  } catch { res.status(401).json({ error: "Unauthorized" }); }
}
function admin(req, res, next) {
  if (!req.session.adminSessionId) return res.status(401).json({ error: "Sign in to the administration panel" });
  if (![Role.OWNER, Role.ADMIN, Role.STAFF].includes(req.session.role)) return res.status(403).json({ error: "Forbidden" });
  next();
}
function owner(req, res, next) {
  if (req.session.role !== Role.OWNER || !req.session.adminSessionId) return res.status(403).json({ error: "Only the authenticated club owner can do this" });
  next();
}
const safeUser = u => ({ id: u.id, telegramId: String(u.telegramId || "").startsWith("system-owner-") ? null : u.telegramId, firstName: u.firstName, username: u.username, phone: u.phone || null, role: u.role });
// Normalize international phone numbers. Russian national numbers beginning with 8
// are converted to +7; all other numbers must include their country code.
function normalizePhone(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || !/^\+?[0-9\s().-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  let normalized = raw.startsWith("+") ? `+${digits}` : null;
  if (!raw.startsWith("+") && digits.length === 11 && digits.startsWith("8")) normalized = `+7${digits.slice(1)}`;
  if (!raw.startsWith("+") && digits.length === 11 && digits.startsWith("7")) normalized = `+${digits}`;
  if (!normalized || !/^\+[1-9]\d{7,14}$/.test(normalized)) return null;
  return normalized;
}
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Finish tournaments automatically once their configured end time has passed.
// Legacy tournaments without endsAt stay active until an administrator sets an end time.
async function finishExpiredTournaments() {
  const result = await prisma.tournament.updateMany({
    where: {
      status: { in: [TournamentStatus.OPEN, TournamentStatus.CLOSED] },
      endsAt: { lte: new Date() }
    },
    data: { status: TournamentStatus.FINISHED }
  });
  if (result.count) console.info(`[tournaments] automatically finished ${result.count} expired tournament(s)`);
  return result.count;
}

app.get("/api/health", asyncRoute(async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    console.error("[health] database check failed", error);
    return res.status(503).json({ ok: false, database: "error", telegramConfigured: Boolean(BOT_TOKEN) });
  }
  res.json({ ok: true, database: "connected", telegramConfigured: Boolean(BOT_TOKEN), bootstrapEnabled: Boolean(BOOTSTRAP_SECRET) });
}));
app.post("/api/auth/telegram", rateLimitAuth, asyncRoute(async (req, res) => {
  const initData = req.body?.initData;
  if (typeof initData !== "string" || !initData) {
    console.warn("[telegram-auth] initData is missing; open the Mini App from the Telegram bot");
    return res.status(401).json({ error: "Telegram initData is missing. Open the Mini App from the Telegram bot.", code: "TELEGRAM_INIT_DATA_MISSING" });
  }
  const tgUser = verifyTelegramInitData(initData);
  if (!tgUser?.id) {
    console.warn(`[telegram-auth] initData validation failed (length=${initData.length}, botTokenConfigured=${Boolean(BOT_TOKEN)})`);
    return res.status(401).json({ error: "Telegram authorization data is invalid or expired. Check BOT_TOKEN and open the Mini App again.", code: "TELEGRAM_INIT_DATA_INVALID" });
  }
  const telegramId = String(tgUser.id);
  const user = await prisma.user.upsert({
    where: { telegramId },
    update: { firstName: tgUser.first_name || null, username: tgUser.username || null },
    create: { telegramId, firstName: tgUser.first_name || null, username: tgUser.username || null }
  });
  const token = jwt.sign({ sub: user.id, telegramId }, JWT_SECRET, { expiresIn: "7d" });
  console.info("[telegram-auth] authorization successful");
  res.json({ token, user: safeUser(user) });
}));
app.get("/api/me", auth, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.session.sub } });
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({ user: safeUser(user), adminSession: Boolean(req.session.adminSessionId) });
}));

// One-time bootstrap: assigns the first OWNER or lets an existing OWNER create credentials once. Remove OWNER_BOOTSTRAP_SECRET after setup.
// Bootstrap is protected by the one-time secret and rate limit, not by Telegram auth.
// If no Telegram owner exists yet, create a system owner account so setup works even
// when Telegram initData is unavailable. The shared admin login is not bound to a Telegram ID.
app.post("/api/admin/bootstrap", rateLimitAuth, asyncRoute(async (req, res) => {
  if (!BOOTSTRAP_SECRET) return res.status(404).json({ error: "Bootstrap is disabled" });
  const { secret, username, password } = req.body || {};
  if (typeof secret !== "string" || Buffer.byteLength(secret) !== Buffer.byteLength(BOOTSTRAP_SECRET) || !crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(BOOTSTRAP_SECRET)))
    return res.status(403).json({ error: "Invalid bootstrap secret" });
  if (!/^[a-zA-Z0-9_.-]{4,32}$/.test(username || "") || typeof password !== "string" || password.length < 12 || password.length > 128)
    return res.status(400).json({ error: "Username must be 4–32 characters; password must be at least 12 characters" });
  const passwordHash = await bcrypt.hash(password, 12);
  let result;
  try {
    result = await prisma.$transaction(async tx => {
      const owners = await tx.user.findMany({ where: { role: Role.OWNER }, include: { adminCredential: true } });
      if (owners.length > 1 || owners.some(u => u.adminCredential)) throw new Error("OWNER_EXISTS");
      let user;
      if (owners.length === 1) {
        user = owners[0];
      } else {
        user = await tx.user.create({
          data: { telegramId: `system-owner-${crypto.randomUUID()}`, firstName: "Владелец клуба", role: Role.OWNER }
        });
      }
      await tx.adminCredential.create({ data: { userId: user.id, username, passwordHash } });
      return user;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (e) {
    if (e.message === "OWNER_EXISTS" || e.code === "P2034" || e.code === "P2002")
      return res.status(409).json({ error: "Первичная настройка уже выполнена. Используйте вход в админку." });
    throw e;
  }
  res.status(201).json({ ok: true, user: safeUser(result), message: "Owner credentials configured. Remove OWNER_BOOTSTRAP_SECRET from environment." });
}));
app.post("/api/admin/login", rateLimitAuth, asyncRoute(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") return res.status(400).json({ error: "Username and password are required" });
  const credential = await prisma.adminCredential.findUnique({ where: { username }, include: { user: true } });
  // Shared club-admin credentials: possession of the username and password grants access.
  // No Telegram JWT or Telegram ID is required for this login endpoint.
  const valid = credential && credential.enabled && [Role.OWNER, Role.ADMIN, Role.STAFF].includes(credential.user.role)
    ? await bcrypt.compare(password, credential.passwordHash) : false;
  if (!valid) return res.status(401).json({ error: "Invalid administrative credentials" });
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  await prisma.adminSession.create({ data: { id, userId: credential.userId, expiresAt } });
  const token = jwt.sign({ sub: credential.userId, adminSessionId: id }, JWT_SECRET, { expiresIn: "8h" });
  res.json({ token, user: safeUser(credential.user), expiresAt, sharedAdminAccess: true });
}));
app.post("/api/admin/logout", auth, asyncRoute(async (req, res) => {
  if (req.session.adminSessionId) await prisma.adminSession.updateMany({ where: { id: req.session.adminSessionId, userId: req.session.sub, revokedAt: null }, data: { revokedAt: new Date() } });
  res.json({ ok: true });
}));

app.get("/api/tournaments", asyncRoute(async (_req, res) => {
  await finishExpiredTournaments();
  const rows = await prisma.tournament.findMany({ where: { status: { in: [TournamentStatus.OPEN, TournamentStatus.CLOSED] } }, orderBy: { startsAt: "asc" }, include: { _count: { select: { registrations: true } } } });
  res.json(rows.map(t => ({ ...t, registered: t._count.registrations, available: Math.max(0, t.capacity - t._count.registrations) })));
}));
app.get("/api/my/registrations", auth, asyncRoute(async (req, res) => {
  const rows = await prisma.registration.findMany({ where: { userId: req.session.sub }, include: { tournament: true }, orderBy: { createdAt: "desc" } });
  res.json(rows);
}));
app.post("/api/tournaments/:id/register", auth, asyncRoute(async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: "Укажите корректный номер телефона с кодом страны, например +7 999 123-45-67." });
  await finishExpiredTournaments();
  try {
    const result = await prisma.$transaction(async tx => {
      const t = await tx.tournament.findUnique({ where: { id: req.params.id } });
      if (!t || t.status !== TournamentStatus.OPEN || t.startsAt <= new Date() || (t.endsAt && t.endsAt <= new Date())) throw new Error("REGISTRATION_CLOSED");
      const existing = await tx.registration.findUnique({ where: { userId_tournamentId: { userId: req.session.sub, tournamentId: t.id } } });
      if (existing) throw new Error("ALREADY_REGISTERED");
      const count = await tx.registration.count({ where: { tournamentId: t.id } });
      if (count >= t.capacity) throw new Error("FULL");
      await tx.user.update({ where: { id: req.session.sub }, data: { phone } });
      return tx.registration.create({ data: { userId: req.session.sub, tournamentId: t.id, phone } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json(result);
  } catch (e) {
    if (["FULL", "ALREADY_REGISTERED", "REGISTRATION_CLOSED"].includes(e.message)) {
      const status = e.message === "REGISTRATION_CLOSED" ? 400 : 409;
      return res.status(status).json({ error: e.message === "FULL" ? "No places left" : e.message === "ALREADY_REGISTERED" ? "Already registered" : "Registration closed" });
    }
    if (e.code === "P2002" || e.code === "P2034") return res.status(409).json({ error: "Registration conflict. Please try again." });
    throw e;
  }
}));
app.delete("/api/tournaments/:id/register", auth, asyncRoute(async (req, res) => {
  await prisma.registration.deleteMany({ where: { userId: req.session.sub, tournamentId: req.params.id } });
  res.json({ ok: true });
}));

app.post("/api/admin/tournaments", auth, admin, asyncRoute(async (req, res) => {
  const { title, description, startsAt, endsAt, capacity } = req.body || {};
  const startDate = new Date(startsAt);
  const endDate = new Date(endsAt);
  if (typeof title !== "string" || !title.trim() || title.length > 120 || !startsAt || Number.isNaN(startDate.getTime()) || !endsAt || Number.isNaN(endDate.getTime()) || endDate <= startDate || !Number.isInteger(Number(capacity)) || Number(capacity) < 1 || Number(capacity) > 10000)
    return res.status(400).json({ error: "Укажите корректные название, время начала, время окончания (позже начала) и количество мест." });
  const t = await prisma.tournament.create({ data: { title: title.trim(), description: typeof description === "string" ? description.slice(0, 2000) : null, startsAt: startDate, endsAt: endDate, capacity: Number(capacity) } });
  res.status(201).json(t);
}));
app.get("/api/admin/tournaments", auth, admin, asyncRoute(async (_req, res) => {
  await finishExpiredTournaments();
  const rows = await prisma.tournament.findMany({ where: { status: { not: TournamentStatus.FINISHED } }, orderBy: { startsAt: "asc" }, include: { _count: { select: { registrations: true } } } });
  res.json(rows.map(t => ({ ...t, registered: t._count.registrations, available: Math.max(0, t.capacity - t._count.registrations) })));
}));
app.get("/api/admin/tournaments/archive", auth, admin, asyncRoute(async (_req, res) => {
  await finishExpiredTournaments();
  const rows = await prisma.tournament.findMany({ where: { status: TournamentStatus.FINISHED }, orderBy: [{ endsAt: "desc" }, { startsAt: "desc" }], include: { _count: { select: { registrations: true } } } });
  res.json(rows.map(t => ({ ...t, registered: t._count.registrations, available: Math.max(0, t.capacity - t._count.registrations) })));
}));
app.patch("/api/admin/tournaments/:id", auth, admin, asyncRoute(async (req, res) => {
  const allowed = {};
  if (req.body?.title !== undefined) { if (typeof req.body.title !== "string" || !req.body.title.trim() || req.body.title.length > 120) return res.status(400).json({ error: "Invalid title" }); allowed.title = req.body.title.trim(); }
  if (req.body?.description !== undefined) allowed.description = typeof req.body.description === "string" ? req.body.description.slice(0, 2000) : null;
  if (req.body?.startsAt !== undefined) { const d = new Date(req.body.startsAt); if (Number.isNaN(d.getTime())) return res.status(400).json({ error: "Invalid start date" }); allowed.startsAt = d; }
  if (req.body?.endsAt !== undefined) { const d = new Date(req.body.endsAt); if (Number.isNaN(d.getTime())) return res.status(400).json({ error: "Invalid end date" }); allowed.endsAt = d; }
  if (req.body?.capacity !== undefined) { const c = Number(req.body.capacity); if (!Number.isInteger(c) || c < 1 || c > 10000) return res.status(400).json({ error: "Invalid capacity" }); allowed.capacity = c; }
  if (req.body?.status !== undefined) { if (!Object.values(TournamentStatus).includes(req.body.status)) return res.status(400).json({ error: "Invalid status" }); allowed.status = req.body.status; }
  if (!Object.keys(allowed).length) return res.status(400).json({ error: "No changes supplied" });
  const existing = await prisma.tournament.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Tournament not found" });
  const effectiveStart = allowed.startsAt || existing.startsAt;
  const effectiveEnd = allowed.endsAt || existing.endsAt;
  if (effectiveEnd && effectiveEnd <= effectiveStart) return res.status(400).json({ error: "Время окончания должно быть позже времени начала." });
  res.json(await prisma.tournament.update({ where: { id: req.params.id }, data: allowed }));
}));
app.delete("/api/admin/tournaments/:id", auth, admin, asyncRoute(async (req, res) => {
  const existing = await prisma.tournament.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "Tournament not found" });
  await prisma.$transaction(async tx => {
    await tx.registration.deleteMany({ where: { tournamentId: req.params.id } });
    await tx.tournament.delete({ where: { id: req.params.id } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  res.json({ ok: true, deletedId: req.params.id, message: "Tournament and its registrations deleted" });
}));
app.get("/api/admin/registrations", auth, admin, asyncRoute(async (_req, res) => {
  res.json(await prisma.registration.findMany({ include: { user: true, tournament: true }, orderBy: { createdAt: "desc" } }));
}));
app.get("/api/admin/users", auth, admin, asyncRoute(async (_req, res) => {
  const rows = await prisma.user.findMany({ orderBy: { createdAt: "desc" }, include: { adminCredential: { select: { username: true, enabled: true } } } });
  res.json(rows.map(u => ({ ...safeUser(u), adminCredential: u.adminCredential })));
}));
app.patch("/api/admin/users/:id/role", auth, owner, asyncRoute(async (req, res) => {
  const { role } = req.body || {};
  if (![Role.ADMIN, Role.STAFF, Role.USER].includes(role)) return res.status(400).json({ error: "Use the ownership transfer action to assign OWNER" });
  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.role === Role.OWNER) return res.status(400).json({ error: "Transfer ownership instead of changing the owner's role" });
  const updated = await prisma.$transaction(async tx => {
    const changed = await tx.user.update({ where: { id: target.id }, data: { role } });
    if (role === Role.USER) await tx.adminSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return changed;
  });
  res.json({ user: safeUser(updated) });
}));
app.post("/api/admin/users/:id/credentials", auth, owner, rateLimitAuth, asyncRoute(async (req, res) => {
  const { username, password } = req.body || {};
  if (!/^[a-zA-Z0-9_.-]{4,32}$/.test(username || "") || typeof password !== "string" || password.length < 12 || password.length > 128)
    return res.status(400).json({ error: "Username must be 4–32 characters; password must be at least 12 characters" });
  const target = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!target || target.role === Role.USER) return res.status(400).json({ error: "Assign ADMIN or STAFF role before creating credentials" });
  const passwordHash = await bcrypt.hash(password, 12);
  const credential = await prisma.$transaction(async tx => {
    const saved = await tx.adminCredential.upsert({ where: { userId: target.id }, create: { userId: target.id, username, passwordHash }, update: { username, passwordHash, enabled: true } });
    await tx.adminSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return saved;
  });
  res.json({ ok: true, username: credential.username, message: "Credentials updated; previous admin sessions were revoked." });
}));
app.post("/api/admin/transfer-owner", auth, owner, asyncRoute(async (req, res) => {
  const { userId } = req.body || {};
  if (typeof userId !== "string" || userId === req.session.sub) return res.status(400).json({ error: "Select another club member" });
  const target = await prisma.user.findUnique({ where: { id: userId }, include: { adminCredential: true } });
  if (!target || !target.adminCredential?.enabled) return res.status(400).json({ error: "The new owner must have an active admin login and password" });
  await prisma.$transaction(async tx => {
    await tx.user.update({ where: { id: req.session.sub }, data: { role: Role.ADMIN } });
    await tx.user.update({ where: { id: target.id }, data: { role: Role.OWNER } });
    await tx.adminSession.updateMany({ where: { userId: req.session.sub, revokedAt: null }, data: { revokedAt: new Date() } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  res.json({ ok: true, message: "Ownership transferred. Your administrative sessions have been revoked." });
}));
app.post("/api/admin/registrations", auth, admin, asyncRoute(async (req, res) => {
  const { tournamentId, telegramId } = req.body || {};
  const phone = normalizePhone(req.body?.phone);
  if (!tournamentId || !/^\d+$/.test(String(telegramId || ""))) return res.status(400).json({ error: "Tournament and numeric Telegram ID are required" });
  if (!phone) return res.status(400).json({ error: "Для ручной регистрации укажите корректный номер телефона с кодом страны." });
  await finishExpiredTournaments();
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!tournament || tournament.status !== TournamentStatus.OPEN || tournament.startsAt <= new Date() || (tournament.endsAt && tournament.endsAt <= new Date())) return res.status(400).json({ error: "Tournament registration is closed" });
  const user = await prisma.user.findUnique({ where: { telegramId: String(telegramId) } });
  if (!user) return res.status(404).json({ error: "User must open the Mini App once before manual registration" });
  try {
    const result = await prisma.$transaction(async tx => {
      const count = await tx.registration.count({ where: { tournamentId } });
      if (count >= tournament.capacity) throw new Error("FULL");
      await tx.user.update({ where: { id: user.id }, data: { phone } });
      return tx.registration.create({ data: { userId: user.id, tournamentId, phone } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    res.status(201).json(result);
  } catch (e) {
    if (e.message === "FULL") return res.status(409).json({ error: "No places left" });
    if (e.code === "P2002") return res.status(409).json({ error: "Already registered" });
    throw e;
  }
}));
app.delete("/api/admin/registrations/:id", auth, admin, asyncRoute(async (req, res) => {
  const result = await prisma.registration.deleteMany({ where: { id: req.params.id } });
  if (!result.count) return res.status(404).json({ error: "Registration not found" });
  res.json({ ok: true });
}));

app.use((err, _req, res, _next) => {
  if (err?.code === "P2002") return res.status(409).json({ error: "This value is already in use" });
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(__dirname, "../../web/dist");
app.use(express.static(webDist));
app.get("*", (_req, res) => res.sendFile(path.join(webDist, "index.html")));
app.listen(PORT, () => {
  console.log(`ALL82in API listening on ${PORT}`);
  finishExpiredTournaments().catch(error => console.error("[tournaments] initial expiry check failed", error));
  const expiryTimer = setInterval(() => {
    finishExpiredTournaments().catch(error => console.error("[tournaments] expiry check failed", error));
  }, 60_000);
  expiryTimer.unref?.();
});
