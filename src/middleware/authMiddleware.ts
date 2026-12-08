import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../db.js';
import { getJwtSecret } from '../config/auth.js';

export interface AuthRequest extends Request {
  user?: any;
}

/** Requires a valid login token for an account that still exists. */
export const authMiddleware = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No token provided' });
    return;
  }

  const token = authHeader.split(' ')[1];

  let decoded: any;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  try {
    const userQuery = await pool.query('SELECT student_id FROM students WHERE student_id = $1', [decoded.student_id]);
    if (userQuery.rows.length === 0) {
      res.status(401).json({ error: 'User not found' });
      return;
    }
  } catch (err) {
    console.error('authMiddleware: account lookup failed:', (err as Error)?.message ?? err);
    res.status(500).json({ error: 'Could not check your login. Please try again.' });
    return;
  }

  req.user = {
    ...decoded,
    id: decoded.student_id, // student_id is the primary key
  };
  next();
};

/** Lighter check (no database lookup) used by a few older routers. */
export const verifyToken = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    res.status(401).json({ message: 'No token provided' });
    return;
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    res.status(401).json({ message: 'Invalid token format' });
    return;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    (req as any).student = decoded;
    (req as any).user = decoded; // controllers read req.user
    next();
  } catch {
    res.status(403).json({ message: 'Token is invalid or expired' });
  }
};
