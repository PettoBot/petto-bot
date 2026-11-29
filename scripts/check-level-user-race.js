// A simultaneous first XP award for one member must not turn the second insert into a priority error.
const assert = require('node:assert/strict');
const path = require('node:path');

const userRows = new Map();
const reads = [];
let releaseReads;
const bothReads = new Promise((resolve) => { releaseReads = resolve; });
let initialReads = 0;

const database = {
  from(table) {
    assert.equal(table, 'level_users');
    const query = { operation: 'read', filters: {} };
    const chain = {
      select() { return chain; },
      eq(column, value) { query.filters[column] = value; return chain; },
      insert(row) { query.operation = 'insert'; query.row = row; return chain; },
      async maybeSingle() {
        const key = `${query.filters.guild_id}:${query.filters.user_id}`;
        if (!userRows.has(key)) {
          initialReads += 1;
          if (initialReads === 2) releaseReads();
          await bothReads;
        }
        return { data: userRows.get(key) ?? null, error: null };
      },
      async single() {
        const key = `${query.row.guild_id}:${query.row.user_id}`;
        if (userRows.has(key)) return { data: null, error: Object.assign(new Error('duplicate key'), { code: '23505' }) };
        const row = { guild_id: query.row.guild_id, user_id: query.row.user_id, xp: 0, level: 0 };
        userRows.set(key, row);
        return { data: row, error: null };
      },
    };
    reads.push(query);
    return chain;
  },
};

function stub(relative, exports) {
  const resolved = require.resolve(path.join(__dirname, '..', relative));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stub('src/db/database.js', database);
stub('src/db/postgres.js', { getPrimaryPool: () => null });
const { ensureUser } = require('../src/db/levelUsers');

(async () => {
  const [first, second] = await Promise.all([ensureUser('g1', 'u1'), ensureUser('g1', 'u1')]);
  assert.deepEqual(first, second, 'both first-award requests continue with the same row');
  assert.equal(userRows.size, 1, 'the unique user row is created once');
  console.log('Checked that simultaneous first XP awards share the created user row.');
})().catch((error) => { console.error(error); process.exit(1); });
