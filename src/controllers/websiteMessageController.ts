import { Request, Response } from 'express';
import type { AuthRequest } from '../middleware/authMiddleware.js';
import {
  WEBSITE_MESSAGE_STATUSES,
  type WebsiteMessageStatus,
  createWebsiteMessage,
  getWebsiteMessages,
  updateWebsiteMessageStatus,
} from '../models/websiteMessageModel.js';
import { mailer, mailFrom } from '../utils/mailer.js';

// Same admin account as the rest of the admin screen (see adminController.ts).
const ADMIN_STUDENT_ID = '22243185';
const isAdmin = (req: AuthRequest) => req.user?.student_id === ADMIN_STUDENT_ID;

// Postgres "relation does not exist": migration 051 has not been run on this database.
const TABLE_MISSING = '42P01';
const TABLE_MISSING_MESSAGE =
  'The website_messages table does not exist yet. Run migrations/051_create_website_messages_table.sql on this database.';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

// Header-safe: no line breaks in anything that goes into a subject line.
const singleLine = (value: string) => value.replace(/[\r\n]+/g, ' ');

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * POST /api/contact
 * Receives contact-form messages from the company website. Each message is saved to
 * website_messages and emailed to the team (CONTACT_NOTIFY_EMAIL, or EMAIL_USER).
 * The request succeeds if at least one of those two steps works.
 */
export const submitWebsiteMessage = async (req: Request, res: Response): Promise<void> => {
  const body = req.body ?? {};

  // Spam trap: real visitors never fill this hidden field. Pretend it worked.
  if (clean(body._gotcha, 200)) {
    res.json({ success: true });
    return;
  }

  const name = singleLine(clean(body.name, 120));
  const email = clean(body.email, 255);
  const organisation = singleLine(clean(body.organisation, 200)) || null;
  const topic = singleLine(clean(body.topic, 100)) || 'General enquiry';
  const message = clean(body.message, 5000);

  if (!name || !message || !EMAIL_PATTERN.test(email)) {
    res.status(400).json({
      success: false,
      message: 'Please include your name, a valid email address and a message.',
    });
    return;
  }

  let saved = false;
  let emailed = false;

  try {
    await createWebsiteMessage({ name, email, organisation, topic, message, ipAddress: req.ip ?? null });
    saved = true;
  } catch (error: any) {
    console.error('⚠️ Website message could not be saved:', error?.message || error);
  }

  const notifyTo = process.env.CONTACT_NOTIFY_EMAIL || process.env.EMAIL_USER;
  if (mailer && notifyTo) {
    const details = [
      ['Name', name],
      ['Email', email],
      ['Organisation', organisation ?? '—'],
      ['Topic', topic],
    ];
    try {
      await mailer.sendMail({
        from: mailFrom,
        to: notifyTo,
        replyTo: { name, address: email },
        subject: `[Website] ${topic} – ${name}`,
        text: `${details.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${message}`,
        html: `
          <table cellpadding="4" style="font-family:sans-serif;font-size:14px">
            ${details.map(([k, v]) => `<tr><td><strong>${k}</strong></td><td>${escapeHtml(v)}</td></tr>`).join('')}
          </table>
          <p style="font-family:sans-serif;font-size:14px;white-space:pre-wrap">${escapeHtml(message)}</p>
          <p style="font-family:sans-serif;font-size:12px;color:#6b7280">Reply to this email to answer ${escapeHtml(name)} directly.</p>`,
      });
      emailed = true;
    } catch (error: any) {
      console.error('⚠️ Website message email failed:', error?.message || error);
    }
  }

  if (!saved && !emailed) {
    res.status(500).json({
      success: false,
      message: 'We could not send your message right now. Please try again later.',
    });
    return;
  }

  res.json({ success: true, message: 'Thanks! Your message has been sent.' });
};

/**
 * GET /api/admin/website-messages (admin only)
 * Every website message, newest first, for the "Website" tab of the app's admin screen.
 */
export const listWebsiteMessagesAdmin = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ error: 'Access denied. Admin privileges required.' });
    return;
  }

  try {
    const messages = await getWebsiteMessages();
    res.json({ success: true, messages });
  } catch (error: any) {
    console.error('❌ Get website messages error:', error?.message || error);
    if (error?.code === TABLE_MISSING) {
      res.status(503).json({ error: TABLE_MISSING_MESSAGE });
      return;
    }
    res.status(500).json({ error: 'Failed to load website messages' });
  }
};

/**
 * PUT /api/admin/website-messages/:id/status (admin only)
 * Body: { status: 'new' | 'read' | 'replied' | 'archived' }
 */
export const updateWebsiteMessageStatusAdmin = async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ error: 'Access denied. Admin privileges required.' });
    return;
  }

  const id = Number(req.params.id);
  const status = req.body?.status as WebsiteMessageStatus;

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid message id' });
    return;
  }
  if (!WEBSITE_MESSAGE_STATUSES.includes(status)) {
    res.status(400).json({ error: `Status must be one of: ${WEBSITE_MESSAGE_STATUSES.join(', ')}` });
    return;
  }

  try {
    const updated = await updateWebsiteMessageStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: 'Website message not found' });
      return;
    }
    res.json({ success: true, message: updated });
  } catch (error: any) {
    console.error('❌ Update website message error:', error?.message || error);
    if (error?.code === TABLE_MISSING) {
      res.status(503).json({ error: TABLE_MISSING_MESSAGE });
      return;
    }
    res.status(500).json({ error: 'Failed to update website message' });
  }
};
