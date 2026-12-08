import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware.js';
import { ThroneModel } from '../models/throneModel.js';
import { ADMIN_STUDENT_ID } from '../config/listingFees.js';
import { awardThronesForWeek, lastCompletedWeekStart } from '../services/throneJob.js';

export class ThroneController {
  // Calculate thrones for the last completed week (admin only). The server also
  // does this automatically every week (services/throneJob.ts).
  static async calculateWeeklyThrones(req: AuthRequest, res: Response) {
    try {
      if (String(req.user?.student_id ?? '') !== ADMIN_STUDENT_ID && req.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Access denied. Admin privileges required.' });
      }

      const weekStart = lastCompletedWeekStart();
      const awarded = await awardThronesForWeek(weekStart);
      if (awarded === null) {
        return res.status(400).json({ error: 'Thrones for last week are already calculated (or being calculated)' });
      }
      const thrones = await ThroneModel.getThroneHoldersForWeek(weekStart);
      res.json({ thrones, weekStart, awarded });
    } catch (error) {
      console.error('Error calculating weekly thrones:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Get current throne holders
  static async getCurrentThroneHolders(req: AuthRequest, res: Response) {
    try {
      const throneHolders = await ThroneModel.getCurrentThroneHolders();
      res.json({ throneHolders });
    } catch (error) {
      console.error('Error fetching current throne holders:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Get throne holders for a specific week
  static async getThroneHoldersForWeek(req: AuthRequest, res: Response) {
    try {
      const weekStart = new Date(req.params.weekStart);
      const throneHolders = await ThroneModel.getThroneHoldersForWeek(weekStart);
      res.json({ throneHolders });
    } catch (error) {
      console.error('Error fetching throne holders for week:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Get user's throne history
  static async getUserThroneHistory(req: AuthRequest, res: Response) {
    try {
      const userId = req.params.userId;
      const limit = parseInt(req.query.limit as string) || 10;

      const history = await ThroneModel.getUserThroneHistory(userId, limit);
      res.json({ history });
    } catch (error) {
      console.error('Error fetching user throne history:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Get throne statistics
  static async getThroneStats(req: AuthRequest, res: Response) {
    try {
      const throneType = req.query.throneType as string;
      const stats = await ThroneModel.getThroneStats(throneType);
      res.json({ stats });
    } catch (error) {
      console.error('Error fetching throne stats:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Get throne types
  static async getThroneTypes(req: AuthRequest, res: Response) {
    try {
      const throneTypes = ThroneModel.getThroneTypes();
      res.json({ throneTypes });
    } catch (error) {
      console.error('Error fetching throne types:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
