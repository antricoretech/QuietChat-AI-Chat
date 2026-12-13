import { pgPool } from './clients.js';

export async function getOrCreateWallet(userId, initialBalance = 100) {
  await pgPool.query(
    `INSERT INTO user_wallets (user_id, coin_balance)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, initialBalance]
  );

  const { rows } = await pgPool.query(
    'SELECT user_id, coin_balance, updated_at FROM user_wallets WHERE user_id = $1',
    [userId]
  );
  return rows[0];
}

export async function deductCoins({ userId, amount, reason, personaId = null, txId }) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO user_wallets (user_id, coin_balance)
       VALUES ($1, 100)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );

    const { rows: updated } = await client.query(
      `UPDATE user_wallets
       SET coin_balance = coin_balance - $2, updated_at = NOW()
       WHERE user_id = $1 AND coin_balance >= $2
       RETURNING coin_balance`,
      [userId, amount]
    );

    if (updated.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'INSUFFICIENT_COINS' };
    }

    await client.query(
      `INSERT INTO coin_transactions (tx_id, user_id, delta, reason, persona_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [txId, userId, -Math.abs(amount), reason, personaId]
    );

    await client.query('COMMIT');
    return { ok: true, coinBalance: updated[0].coin_balance };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function refundCoins({ userId, amount, reason, personaId = null, refundTxId }) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    const { rows: inserted } = await client.query(
      `INSERT INTO coin_transactions (tx_id, user_id, delta, reason, persona_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tx_id) DO NOTHING
       RETURNING tx_id`,
      [refundTxId, userId, Math.abs(amount), reason, personaId]
    );

    if (inserted.length === 0) {
      await client.query('ROLLBACK');
      return { ok: true, alreadyRefunded: true };
    }

    const { rows: updated } = await client.query(
      `UPDATE user_wallets
       SET coin_balance = coin_balance + $2, updated_at = NOW()
       WHERE user_id = $1
       RETURNING coin_balance`,
      [userId, Math.abs(amount)]
    );

    await client.query('COMMIT');
    return {
      ok: true,
      alreadyRefunded: false,
      coinBalance: updated[0]?.coin_balance ?? 0,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function topupCoins({ userId, amount, reason = 'local_test_topup', txId }) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO user_wallets (user_id, coin_balance)
       VALUES ($1, 100)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );

    const { rows: updated } = await client.query(
      `UPDATE user_wallets
       SET coin_balance = coin_balance + $2, updated_at = NOW()
       WHERE user_id = $1
       RETURNING coin_balance`,
      [userId, Math.abs(amount)]
    );

    await client.query(
      `INSERT INTO coin_transactions (tx_id, user_id, delta, reason, persona_id)
       VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (tx_id) DO NOTHING`,
      [txId, userId, Math.abs(amount), reason]
    );

    await client.query('COMMIT');
    return { ok: true, coinBalance: updated[0].coin_balance };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
