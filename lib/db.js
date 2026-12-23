import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Wrapper to get a client with Melbourne time zone
export async function getClientWithTimezone() {
  const client = await pool.connect();
  try {
    await client.query("SET TIME ZONE 'Australia/Melbourne'");
  } catch (err) {
    // P55: the caller never receives this client, so only we can give it back. Passing the error closes
    // the connection instead of reusing one whose time zone was never set.
    client.release(err);
    throw err;
  }
  return client;
}
