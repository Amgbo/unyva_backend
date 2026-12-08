import { pool } from '../db.js';

export interface Throne {
  id: number;
  student_id: string;
  throne_type_id: number;
  throne_type?: string;
  week_start: Date;
  week_end?: Date;
  points_earned: number;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface ThroneType {
  id: number;
  name: string;
  description: string;
  points_required: number;
  is_active: boolean;
}

export interface ThroneWinner {
  throne_type: string;
  user: {
    student_id: string;
    first_name: string;
    last_name: string;
    profile_picture?: string;
  };
  score: number;
  week_start: string;
  week_end: string;
}

export interface UserThroneHistory {
  throne: Throne;
  week_label: string;
}

/** "2026-11-30" from a local-midnight Date (weeks start Monday 00:00 server time). */
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The week as [start, next Monday): the whole of Sunday counts. */
const weekBounds = (weekStart: Date): [string, string] => {
  const next = new Date(weekStart);
  next.setDate(weekStart.getDate() + 7);
  return [ymd(weekStart), ymd(next)];
};

/**
 * Rows from one data source. A table or column this database does not have
 * (older or newer schema) skips that source instead of failing every throne.
 */
async function sourceRows(label: string, sql: string, params: unknown[]): Promise<any[]> {
  try {
    return (await pool.query(sql, params)).rows;
  } catch (err: any) {
    if (err?.code === '42P01' || err?.code === '42703') {
      console.warn(`[thrones] Skipping ${label}: ${err.message}`);
      return [];
    }
    throw err;
  }
}

/** Adds rows of { student_id, n } into a running total, weighted. */
function addScores(totals: Map<string, number>, rows: any[], weight = 1): void {
  for (const row of rows) {
    if (row.student_id == null) continue; // deleted accounts
    const id = String(row.student_id);
    totals.set(id, (totals.get(id) ?? 0) + Number(row.n) * weight);
  }
}

/** Highest score; ties go to the lower student ID so the result is stable. */
function topScorer(totals: Map<string, number>): { studentId: string; score: number } | null {
  let best: { studentId: string; score: number } | null = null;
  for (const [studentId, score] of totals) {
    if (score <= 0) continue;
    if (!best || score > best.score || (score === best.score && studentId < best.studentId)) {
      best = { studentId, score };
    }
  }
  return best;
}

export class ThroneModel {
  // Calculate and save thrones for a specific week. Each throne type is
  // worked out on its own, so one failing does not cost the others.
  static async calculateWeeklyThrones(weekStart: Date): Promise<Throne[]> {
    const thrones: Throne[] = [];
    const calculations: Array<[string, (w: Date) => Promise<Throne[]>]> = [
      ['top_seller', (w) => this.calculateTopSellerThrone(w)],
      ['most_trusted_seller', (w) => this.calculateMostTrustedSellerThrone(w)],
      ['most_followed_student', (w) => this.calculateMostFollowedStudentThrone(w)],
      ['most_active_student', (w) => this.calculateMostActiveStudentThrone(w)],
    ];

    const failures: string[] = [];
    for (const [name, calculate] of calculations) {
      try {
        thrones.push(...(await calculate(weekStart)));
      } catch (error: any) {
        failures.push(name);
        console.error(`[thrones] ${name} failed for the week of ${ymd(weekStart)}:`, error?.message ?? error);
      }
    }

    if (failures.length === calculations.length) {
      throw new Error(`Every throne calculation failed (${failures.join(', ')})`);
    }
    return thrones;
  }

  /** Saves the winner of one throne type for a week (once: a second run changes nothing). */
  static async awardThrone(typeName: string, weekStart: Date, studentId: string, points: number): Promise<Throne[]> {
    const throneTypeId = await this.getThroneTypeId(typeName);
    // ON CONFLICT without a target works with whichever unique rule the table
    // has: (throne_type_id, week_start) after migration 056, or the older
    // (student_id, week_start), where a student already holding a throne that
    // week keeps just that one.
    const result = await pool.query(
      `INSERT INTO thrones (student_id, throne_type_id, week_start, points_earned)
       SELECT $1, $2, $3::date, $4
        WHERE NOT EXISTS (SELECT 1 FROM thrones WHERE throne_type_id = $2 AND week_start = $3::date)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [studentId, throneTypeId, ymd(weekStart), Math.max(1, Math.round(points))]
    );
    return result.rows;
  }

  // Top Seller: most completed deals in the week (delivered orders, plus
  // completed deliveries whose order is not already counted).
  static async calculateTopSellerThrone(weekStart: Date): Promise<Throne[]> {
    const [from, to] = weekBounds(weekStart);
    const totals = new Map<string, number>();

    addScores(
      totals,
      await sourceRows(
        'delivered orders',
        `SELECT seller_id AS student_id, COUNT(*)::int AS n
           FROM orders
          WHERE status = 'delivered' AND created_at >= $1::date AND created_at < $2::date
          GROUP BY seller_id`,
        [from, to]
      )
    );
    addScores(
      totals,
      await sourceRows(
        'completed deliveries',
        `SELECT d.seller_id AS student_id, COUNT(*)::int AS n
           FROM deliveries d
          WHERE d.status = 'completed' AND d.created_at >= $1::date AND d.created_at < $2::date
            AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = d.order_id AND o.status = 'delivered')
          GROUP BY d.seller_id`,
        [from, to]
      )
    );

    const winner = topScorer(totals);
    return winner ? this.awardThrone('top_seller', weekStart, winner.studentId, winner.score) : [];
  }

  // Most Trusted Seller: highest average rating over all their product and
  // service reviews, with at least 3 reviews. Points are the average x 100.
  static async calculateMostTrustedSellerThrone(weekStart: Date): Promise<Throne[]> {
    const sums = new Map<string, { total: number; count: number }>();
    const add = (rows: any[]) => {
      for (const row of rows) {
        if (row.student_id == null) continue;
        const id = String(row.student_id);
        const current = sums.get(id) ?? { total: 0, count: 0 };
        current.total += Number(row.total);
        current.count += Number(row.count);
        sums.set(id, current);
      }
    };

    add(
      await sourceRows(
        'product reviews',
        `SELECT p.student_id, SUM(pr.rating)::int AS total, COUNT(*)::int AS count
           FROM product_reviews pr
           JOIN products p ON p.id = pr.product_id
          WHERE pr.rating BETWEEN 1 AND 5 AND pr.student_id IS DISTINCT FROM p.student_id
          GROUP BY p.student_id`,
        []
      )
    );
    add(
      await sourceRows(
        'service reviews',
        `SELECT COALESCE(sr.provider_id, s.student_id) AS student_id, SUM(sr.rating)::int AS total, COUNT(*)::int AS count
           FROM service_reviews sr
           LEFT JOIN services s ON s.id = sr.service_id
          WHERE sr.rating BETWEEN 1 AND 5
          GROUP BY COALESCE(sr.provider_id, s.student_id)`,
        []
      )
    );

    let best: { studentId: string; avg: number; count: number } | null = null;
    for (const [studentId, { total, count }] of sums) {
      if (count < 3) continue;
      const avg = total / count;
      if (
        !best ||
        avg > best.avg ||
        (avg === best.avg && (count > best.count || (count === best.count && studentId < best.studentId)))
      ) {
        best = { studentId, avg, count };
      }
    }
    return best ? this.awardThrone('most_trusted_seller', weekStart, best.studentId, best.avg * 100) : [];
  }

  // Most Followed Student: most new followers gained in the week.
  static async calculateMostFollowedStudentThrone(weekStart: Date): Promise<Throne[]> {
    const [from, to] = weekBounds(weekStart);
    const totals = new Map<string, number>();
    addScores(
      totals,
      await sourceRows(
        'new followers',
        `SELECT following_id AS student_id, COUNT(*)::int AS n
           FROM follows
          WHERE created_at >= $1::date AND created_at < $2::date
          GROUP BY following_id`,
        [from, to]
      )
    );
    const winner = topScorer(totals);
    return winner ? this.awardThrone('most_followed_student', weekStart, winner.studentId, winner.score) : [];
  }

  // Most Active Student: weighted activity in the week
  //   product views 0.3 · service bookings received 0.3 · orders placed 0.2 · reviews written 0.2
  static async calculateMostActiveStudentThrone(weekStart: Date): Promise<Throne[]> {
    const [from, to] = weekBounds(weekStart);
    const totals = new Map<string, number>();

    addScores(
      totals,
      await sourceRows(
        'product views',
        `SELECT student_id, COUNT(*)::int AS n FROM product_views
          WHERE viewed_at >= $1::date AND viewed_at < $2::date GROUP BY student_id`,
        [from, to]
      ),
      0.3
    );
    addScores(
      totals,
      await sourceRows(
        'service bookings',
        `SELECT provider_id AS student_id, COUNT(*)::int AS n FROM service_bookings
          WHERE created_at >= $1::date AND created_at < $2::date GROUP BY provider_id`,
        [from, to]
      ),
      0.3
    );
    addScores(
      totals,
      await sourceRows(
        'orders placed',
        `SELECT customer_id AS student_id, COUNT(*)::int AS n FROM orders
          WHERE created_at >= $1::date AND created_at < $2::date GROUP BY customer_id`,
        [from, to]
      ),
      0.2
    );
    addScores(
      totals,
      await sourceRows(
        'product reviews written',
        `SELECT student_id, COUNT(*)::int AS n FROM product_reviews
          WHERE created_at >= $1::date AND created_at < $2::date GROUP BY student_id`,
        [from, to]
      ),
      0.2
    );
    addScores(
      totals,
      await sourceRows(
        'service reviews written',
        `SELECT customer_id AS student_id, COUNT(*)::int AS n FROM service_reviews
          WHERE created_at >= $1::date AND created_at < $2::date GROUP BY customer_id`,
        [from, to]
      ),
      0.2
    );

    const winner = topScorer(totals);
    return winner ? this.awardThrone('most_active_student', weekStart, winner.studentId, winner.score) : [];
  }

  // Helper function to get throne type ID
  static async getThroneTypeId(throneName: string): Promise<number> {
    const query = 'SELECT id FROM throne_types WHERE name = $1';
    const result = await pool.query(query, [throneName]);

    if (result.rows.length === 0) {
      throw new Error(`Throne type '${throneName}' not found`);
    }

    return result.rows[0].id;
  }

  // Get current throne holders (most recent week)
  static async getCurrentThroneHolders(): Promise<ThroneWinner[]> {
    const query = `
      SELECT
        tt.name as throne_type,
        t.points_earned as score,
        t.week_start,
        s.student_id,
        s.first_name,
        s.last_name,
        s.profile_picture
      FROM thrones t
      JOIN throne_types tt ON t.throne_type_id = tt.id
      JOIN students s ON t.student_id = s.student_id
      WHERE t.id IN (
        SELECT DISTINCT ON (throne_type_id) id
        FROM thrones
        ORDER BY throne_type_id, week_start DESC
      )
      ORDER BY t.throne_type_id
    `;

    try {
      const result = await pool.query(query);
      return result.rows.map(row => {
        const wkStart = row.week_start instanceof Date ? row.week_start : new Date(row.week_start);
        const weekEnd = new Date(wkStart);
        weekEnd.setDate(weekEnd.getDate() + 6);

        return {
          throne_type: row.throne_type,
          user: {
            student_id: row.student_id,
            first_name: row.first_name,
            last_name: row.last_name,
            profile_picture: row.profile_picture
          },
          score: row.score,
          week_start: wkStart.toISOString().split('T')[0],
          week_end: weekEnd.toISOString().split('T')[0]
        };
      });
    } catch (error) {
      console.error('Error fetching current throne holders:', error);
      throw error;
    }
  }

  // Get throne holders for a specific week
  static async getThroneHoldersForWeek(weekStart: Date): Promise<ThroneWinner[]> {
    const query = `
      SELECT
        tt.name as throne_type,
        t.points_earned as score,
        t.week_start,
        t.week_end,
        s.student_id,
        s.first_name,
        s.last_name,
        s.profile_picture
      FROM thrones t
      JOIN throne_types tt ON t.throne_type_id = tt.id
      JOIN students s ON t.student_id = s.student_id
      WHERE t.week_start = $1::date
      ORDER BY t.throne_type_id
    `;

    try {
      const result = await pool.query(query, [ymd(weekStart)]);
      return result.rows.map(row => {
        const wkStart = row.week_start instanceof Date ? row.week_start : new Date(row.week_start);
        const wkEnd = row.week_end ? (row.week_end instanceof Date ? row.week_end : new Date(row.week_end)) : null;

        return {
          throne_type: row.throne_type,
          user: {
            student_id: row.student_id,
            first_name: row.first_name,
            last_name: row.last_name,
            profile_picture: row.profile_picture
          },
          score: row.score,
          week_start: wkStart.toISOString().split('T')[0],
          week_end: wkEnd ? wkEnd.toISOString().split('T')[0] : null
        };
      });
    } catch (error) {
      console.error('Error fetching throne holders for week:', error);
      throw error;
    }
  }

  // Get user's throne history
  static async getUserThroneHistory(userId: string, limit: number = 10): Promise<UserThroneHistory[]> {
    const query = `
      SELECT
        t.*,
        tt.name as throne_type,
        TO_CHAR(t.week_start, 'Mon DD, YYYY') as week_label
      FROM thrones t
      JOIN throne_types tt ON t.throne_type_id = tt.id
      WHERE t.student_id = $1
      ORDER BY t.week_start DESC
      LIMIT $2
    `;

    try {
      const result = await pool.query(query, [userId, limit]);
      return result.rows.map(row => ({
        throne: {
          id: row.id,
          student_id: row.student_id,
          throne_type_id: row.throne_type_id,
          throne_type: row.throne_type,
          week_start: row.week_start,
          week_end: row.week_end,
          points_earned: row.points_earned,
          is_active: row.is_active,
          created_at: row.created_at,
          updated_at: row.updated_at
        },
        week_label: row.week_label
      }));
    } catch (error) {
      console.error('Error fetching user throne history:', error);
      throw error;
    }
  }

  // Get throne statistics
  static async getThroneStats(throneType?: string): Promise<{
    totalThrones: number;
    uniqueWinners: number;
    averageScore: number;
  }> {
    let whereClause = '';
    let params: any[] = [];

    if (throneType) {
      whereClause = 'WHERE tt.name = $1';
      params = [throneType];
    }

    const query = `
      SELECT
        COUNT(*) as total_thrones,
        COUNT(DISTINCT t.student_id) as unique_winners,
        AVG(t.points_earned)::DECIMAL(10,2) as average_score
      FROM thrones t
      JOIN throne_types tt ON t.throne_type_id = tt.id
      ${whereClause}
    `;

    try {
      const result = await pool.query(query, params);
      const row = result.rows[0];

      return {
        totalThrones: parseInt(row.total_thrones),
        uniqueWinners: parseInt(row.unique_winners),
        averageScore: parseFloat(row.average_score) || 0
      };
    } catch (error) {
      console.error('Error fetching throne stats:', error);
      throw error;
    }
  }

  // Check if thrones have been calculated for a specific week
  static async areThronesCalculatedForWeek(weekStart: Date): Promise<boolean> {
    const query = 'SELECT COUNT(*) as count FROM thrones WHERE week_start = $1::date';
    const result = await pool.query(query, [ymd(weekStart)]);
    return parseInt(result.rows[0].count) > 0;
  }

  // Get throne types
  static getThroneTypes(): { type: string; name: string; description: string }[] {
    return [
      {
        type: 'top_seller',
        name: 'Top Seller',
        description: 'Most completed deals this week'
      },
      {
        type: 'most_trusted_seller',
        name: 'Most Trusted Seller',
        description: 'Highest rated seller with minimum 3 reviews'
      },
      {
        type: 'most_followed_student',
        name: 'Most Followed Student',
        description: 'Most new followers this week'
      },
      {
        type: 'most_active_student',
        name: 'Most Active Student',
        description: 'Most active in listing and messaging'
      }
    ];
  }
}
