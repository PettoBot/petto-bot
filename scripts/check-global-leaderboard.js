const assert = require('node:assert/strict');
const path = require('node:path');

const calls = [];
const pool = {
  async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.includes('returning xp')) return { rows: [{ xp: '1200' }] };
    if (sql.includes('select show_on_leaderboard')) return { rows: [] };
    if (sql.includes('insert into global_level_users (user_id, show_on_leaderboard)')) return { rows: [] };
    if (sql.includes('select ranked.*')) {
      if (sql.includes('limit $1 offset $2')) return { rows: [{ user_id: '100000000000001', xp: '1200', display_name: 'Liam', avatar_url: null, rank: '2' }] };
      return { rows: [{ user_id: '100000000000002', xp: '2500', display_name: 'Top', avatar_url: null, rank: '1' }] };
    }
    if (sql.includes('coalesce(sum(xp)')) return { rows: [{ total: '2', total_value: '3700', top_three_value: '3700' }] };
    if (sql.includes('select xp from ranked')) return { rows: [{ xp: '1200' }] };
    if (sql.includes('select user_id, xp, show_on_leaderboard')) return { rows: [{ user_id: params[0], xp: String(params[0] === '100000000000003' ? 0 : 1200), show_on_leaderboard: true }] };
    if (sql.includes('count(*) + 1 as rank')) return { rows: [{ rank: '2' }] };
    throw new Error(`Unexpected query: ${sql}`);
  },
};

const postgresPath = require.resolve(path.join(__dirname, '..', 'src/db/postgres'));
require.cache[postgresPath] = { id: postgresPath, filename: postgresPath, loaded: true, exports: { getPrimaryPool: () => pool } };
const { awardGlobalXp, getLeaderboardVisibility, globalXpBoard, setLeaderboardVisibility } = require('../src/db/globalLeveling');

(async () => {
  assert.equal(await awardGlobalXp('invalid', 20, 'No user', null), null, 'invalid user IDs cannot earn global XP');
  assert.equal(calls.length, 0, 'invalid IDs do not touch the database');

  assert.equal(await awardGlobalXp('100000000000001', 20.9, 'Liam', 'liam', null), 1200, 'a valid award returns the updated total');
  const award = calls.at(-1);
  assert.match(award.sql, /last_awarded_at <= now\(\) - interval '60 seconds'/, 'the shared database enforces a cross-shard cooldown');
  assert.deepEqual(award.params, ['100000000000001', 20, 'Liam', 'liam', null], 'XP is rounded down and profile fields are saved');

  assert.equal(await getLeaderboardVisibility('100000000000003'), true, 'new users are visible by default');
  await setLeaderboardVisibility('100000000000001', false);
  assert.deepEqual(calls.at(-1).params, ['100000000000001', false], 'privacy updates are stored per user');

  const board = await globalXpBoard(2, '100000000000001');
  assert.equal(board.rows[0].rank, 2);
  assert.equal(board.rows[0].xp, 1200);
  assert.equal(board.viewer.rank, 2);
  assert.equal(board.viewer.level, 2);
  assert.equal(board.viewer.nextLevel, 3);
  assert.equal(board.viewer.xpToNextLevel, 750);
  assert.equal(board.total, 2);
  assert.equal(board.cutoff, 1200);
  assert.equal(board.topTenCutoff, 1200);
  assert.deepEqual(board.levelRange, { min: 2, max: 3 });
  const firstLevel = await require('../src/db/globalLeveling').globalXpBoard(1, '100000000000003');
  assert.equal(firstLevel.viewer.level, 0);
  assert.equal(firstLevel.viewer.xpToNextLevel, 400, 'the first global level starts at 400 XP');
  assert.ok(calls.some(({ sql }) => /show_on_leaderboard = true/.test(sql)), 'hidden users are excluded from global rankings');
  console.log('Checked global XP awards, shared cooldown, privacy defaults, and leaderboard ranking.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
