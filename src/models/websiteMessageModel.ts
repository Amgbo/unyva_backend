import { pool } from '../db.js';

export const WEBSITE_MESSAGE_STATUSES = ['new', 'read', 'replied', 'archived'] as const;
export type WebsiteMessageStatus = (typeof WEBSITE_MESSAGE_STATUSES)[number];

export interface WebsiteMessage {
  id: number;
  name: string;
  email: string;
  organisation: string | null;
  topic: string;
  message: string;
  status: WebsiteMessageStatus;
  ip_address: string | null;
  created_at: Date;
}

/** What the admin screen sees: everything except the sender's IP address. */
export type WebsiteMessageForAdmin = Omit<WebsiteMessage, 'ip_address'>;

const ADMIN_COLUMNS = 'id, name, email, organisation, topic, message, status, created_at';

export interface NewWebsiteMessage {
  name: string;
  email: string;
  organisation: string | null;
  topic: string;
  message: string;
  ipAddress: string | null;
}

export const createWebsiteMessage = async (input: NewWebsiteMessage): Promise<WebsiteMessage> => {
  const result = await pool.query(
    `INSERT INTO website_messages (name, email, organisation, topic, message, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [input.name, input.email, input.organisation, input.topic, input.message, input.ipAddress],
  );
  return result.rows[0];
};

/** Newest first. */
export const getWebsiteMessages = async (limit = 500): Promise<WebsiteMessageForAdmin[]> => {
  const result = await pool.query(
    `SELECT ${ADMIN_COLUMNS}
     FROM website_messages
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit],
  );
  return result.rows;
};

/** Returns the updated message, or null if there is no message with that id. */
export const updateWebsiteMessageStatus = async (
  id: number,
  status: WebsiteMessageStatus,
): Promise<WebsiteMessageForAdmin | null> => {
  const result = await pool.query(
    `UPDATE website_messages SET status = $2 WHERE id = $1 RETURNING ${ADMIN_COLUMNS}`,
    [id, status],
  );
  return result.rows[0] ?? null;
};
