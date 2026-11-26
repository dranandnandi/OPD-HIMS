/**
 * JS helper to look up WhatsApp backend user ID from auth_id.
 * Kept in JS so .js Netlify functions can import it reliably at runtime.
 */

const getConnectionString = () =>
  process.env.WHATSAPP_DB_CONNECTION_STRING ||
  'postgresql://neondb_owner:npg_HclN2sBL5OIF@ep-solitary-salad-a1alphes-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

// Static import on purpose: a dynamic import('pg') in a deployed .js function
// resolves to pg's ESM entry, which fails to load there ("module is not defined
// in ES module scope"), so every lookup silently returned null.
import pg from 'pg';

const { Pool } = pg;

export async function getUserIdFromAuthId(authId) {
  try {

    const pool = new Pool({
      connectionString: getConnectionString(),
      ssl: {
        rejectUnauthorized: false
      }
    });

    try {
      const result = await pool.query(
        'SELECT id FROM users WHERE auth_id = $1 LIMIT 1',
        [authId]
      );

      await pool.end();

      if (result.rows.length > 0) {
        return result.rows[0].id;
      }

      return null;
    } catch (dbError) {
      await pool.end();
      throw dbError;
    }
  } catch (error) {
    console.error('Error looking up user:', error);
    return null;
  }
}

