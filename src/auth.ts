// Magic-link authentication: passwordless login by emailed one-time link.
//
// Flow: POST /auth/request {email} -> email a link with a single-use token ->
// GET /auth/verify?token=... validates it, opens a session cookie, redirects to
// the app. The session middleware reads that cookie and attaches req.userId, but
// does NOT block unauthenticated requests yet — enforcement and per-user data
// scoping come in later steps, so the app keeps working as before until then.
import type { Express, Request, Response, NextFunction } from 'express';
import {
  getUserByEmail, createUser, createLoginToken, consumeLoginToken,
  createSession, deleteSession, getSessionUser, deleteUser,
  touchLastLogin, getAdminUsers,
} from './store.js';
import { sendMail } from './mailer.js';

const SESSION_COOKIE = 'jm_session';
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function appUrl(): string {
  return (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
}

/** The logged-in user's id for this request, or undefined if not signed in. */
export function currentUserId(req: Request): string | undefined {
  return (req as any).userId;
}

function isAdmin(req: Request): boolean {
  const email = ((req as any).userEmail as string | undefined)?.toLowerCase();
  const admin = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  return !!email && !!admin && email === admin;
}

/** Reads the session cookie and attaches req.userId/req.userEmail when valid. */
export function sessionMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const sid = req.cookies?.[SESSION_COOKIE];
  if (sid) {
    const u = getSessionUser(sid);
    if (u) { (req as any).userId = u.id; (req as any).userEmail = u.email; }
  }
  next();
}

export function registerAuthRoutes(app: Express): void {
  app.post('/auth/request', async (req: Request, res: Response) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Ugyldig e-postadresse' });
      const user = getUserByEmail(email) ?? createUser(email);
      const token = createLoginToken(user.email);
      const link = `${appUrl()}/auth/verify?token=${token}`;
      await sendMail({
        to: user.email,
        subject: 'Logg inn på Job Matcher',
        text: `Klikk for å logge inn (lenken varer i 15 minutter):\n\n${link}\n\nHvis du ikke ba om dette, kan du ignorere denne e-posten.`,
      });
      return res.json({ ok: true });
    } catch (e) { return res.status(500).json({ error: (e as Error).message }); }
  });

  app.get('/auth/verify', (req: Request, res: Response) => {
    const token = String(req.query.token ?? '');
    const email = token ? consumeLoginToken(token) : null;
    if (!email) return res.status(400).send('Lenken er ugyldig eller utløpt. Be om en ny innlogging.');
    const user = getUserByEmail(email) ?? createUser(email);
    const sid = createSession(user.id);
    touchLastLogin(user.id);
    res.cookie(SESSION_COOKIE, sid, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return res.redirect('/');
  });

  // Admin login with a password (ADMIN_PASSWORD) — lets the operator sign in
  // without the magic-link email. Only the single ADMIN_EMAIL account uses this.
  app.post('/auth/admin-login', (req: Request, res: Response) => {
    const password = String(req.body?.password ?? '');
    const expected = process.env.ADMIN_PASSWORD;
    const adminEmail = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
    if (!expected || !adminEmail) return res.status(400).json({ error: 'Admin er ikke konfigurert' });
    if (password !== expected) return res.status(401).json({ error: 'Feil passord' });
    const user = getUserByEmail(adminEmail) ?? createUser(adminEmail);
    const sid = createSession(user.id);
    touchLastLogin(user.id);
    res.cookie(SESSION_COOKIE, sid, {
      httpOnly: true, sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return res.json({ ok: true });
  });

  app.get('/auth/me', (req: Request, res: Response) => {
    const uid = (req as any).userId;
    if (!uid) return res.json({ user: null });
    return res.json({ user: { id: uid, email: (req as any).userEmail, admin: isAdmin(req) } });
  });

  // Admin-only: list users with activity counts (no personal content).
  app.get('/admin/users', (req: Request, res: Response) => {
    if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
    return res.json(getAdminUsers());
  });

  app.post('/auth/logout', (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE];
    if (sid) deleteSession(sid);
    res.clearCookie(SESSION_COOKIE);
    return res.json({ ok: true });
  });

  // GDPR: delete the logged-in account and ALL its data (skills, profile, saved
  // jobs, searches, sessions — via ON DELETE CASCADE). Guarded here because auth
  // routes are registered before the global requireAuth middleware.
  app.delete('/auth/account', (req: Request, res: Response) => {
    const userId = (req as any).userId as string | undefined;
    if (!userId) return res.status(401).json({ error: 'auth required' });
    deleteUser(userId);
    res.clearCookie(SESSION_COOKIE);
    return res.json({ ok: true });
  });
}
