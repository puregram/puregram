import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { it } from 'vitest'

it('keeps SQL storage expiry, sliding touch, and bounded sweeping consistent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'puregram-storage-'))

  try {
    const outfile = join(root, 'storage.js')

    await build({
      entryPoints: [resolve('src/storage.ts')],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      external: ['sdk', 'sdk/db']
    })
    execFileSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { readFile } from 'node:fs/promises';
      import { DatabaseSync } from 'node:sqlite';
      import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
      const database = new DatabaseSync(':memory:');
      database.exec('CREATE TABLE sessions (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER); CREATE INDEX sessions_expires_at_idx ON sessions(expires_at)');
      const db = {
        async get(sql, params) { return database.prepare(sql).get(params ?? {}) ?? null; },
        async run(sql, params) { return database.prepare(sql).run(params ?? {}); }
      };
      let now = 1000;
      const context = createContext({ Date: class extends Date { static now() { return now; } } });
      const sdk = new SyntheticModule(['db', 'kv'], function () { this.setExport('db', db); this.setExport('kv', {}); }, { context });
      const schema = new SyntheticModule(['index', 'integer', 'table', 'text'], function () {
        for (const name of ['index', 'integer', 'table', 'text']) this.setExport(name, () => { throw new Error('unexpected schema execution'); });
      }, { context });
      const module = new SourceTextModule(await readFile(process.argv[1], 'utf8'), { context });
      await module.link(name => name === 'sdk' ? sdk : name === 'sdk/db' ? schema : Promise.reject(new Error(name)));
      await module.evaluate();
      const { TelegramStorage } = module.namespace;
      const persistent = new TelegramStorage({ table: 'sessions', sweepIntervalMs: 0 });
      database.prepare('INSERT INTO sessions VALUES (?, ?, NULL)').run('legacy', JSON.stringify({ value: { count: 7 } }));
      assert.equal((await persistent.get('legacy')).count, 7);
      await persistent.set('undefined', undefined);
      assert.equal(await persistent.has('undefined'), true);
      assert.equal(await persistent.get('undefined'), undefined);
      await persistent.touch('legacy');
      now = 100000;
      assert.equal((await persistent.get('legacy')).count, 7);
      const storage = new TelegramStorage({ table: 'sessions', ttlMs: 1000, sweepIntervalMs: 0 });
      await storage.set('live', { count: 1 });
      now += 500;
      await storage.touch('live');
      now += 500;
      assert.equal(await storage.has('live'), true);
      now += 500;
      assert.equal(await storage.get('live'), undefined);
      assert.equal(database.prepare('SELECT count(*) AS n FROM sessions WHERE key = ?').get('live').n, 0);
      await storage.set('expired', 1);
      now += 1000;
      await storage.touch('expired');
      assert.equal(await storage.has('expired'), false);
      await storage.touch('missing');
      assert.equal(await storage.has('missing'), false);
      await storage.set('cold', 'old');
      now += 1000;
      assert.equal(await new TelegramStorage({ table: 'sessions' }).get('cold'), undefined);
      const insert = database.prepare('INSERT INTO sessions VALUES (?, ?, ?)');
      for (let i = 0; i < 205; i++) insert.run('stale:' + i, '{"value":0}', now - 1);
      const sweeping = new TelegramStorage({ table: 'sessions' });
      const count = () => database.prepare("SELECT count(*) AS n FROM sessions WHERE key LIKE 'stale:%'").get().n;
      await sweeping.set('fresh', 1);
      assert.equal(count(), 105);
      await sweeping.set('fresh', 2);
      assert.equal(count(), 105);
      now += 60000;
      await sweeping.delete('absent');
      assert.equal(count(), 5);
      assert.equal(await sweeping.get('fresh'), 2);
      assert.equal((await sweeping.get('legacy')).count, 7);
      database.close();
    `, outfile], { timeout: 30_000 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps kv storage entries under a prefix with second-granularity ttl and sliding touch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'puregram-storage-'))

  try {
    const outfile = join(root, 'kv-storage.js')

    await build({
      entryPoints: [resolve('src/kv-storage.ts')],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      external: ['sdk']
    })
    execFileSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { readFile } from 'node:fs/promises';
      import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
      let now = 0;
      const entries = new Map();
      const writes = [];
      const reads = [];
      let conflicts = 0;
      const live = key => {
        const entry = entries.get(key);
        if (entry === undefined) return undefined;
        if (entry.expiresAt !== undefined && entry.expiresAt <= now) { entries.delete(key); return undefined; }
        return entry;
      };
      const checkOptions = options => {
        for (const name of Object.keys(options ?? {})) if (name !== 'ttl') throw new TypeError('unknown option ' + name);
        if (options?.ttl !== undefined && (!Number.isInteger(options.ttl) || options.ttl < 1 || options.ttl > 2592000)) throw new TypeError('bad ttl');
      };
      const write = (key, value, options) => {
        checkOptions(options);
        if (!/^[A-Za-z0-9_\\-.:/]{1,128}$/.test(key)) throw new Error('INVALID_REQUEST');
        writes.push({ key, value, ttl: options?.ttl });
        entries.set(key, { json: JSON.stringify(value), expiresAt: options?.ttl === undefined ? undefined : now + options.ttl * 1000 });
      };
      const kv = {
        async get (key, options) { reads.push(options); const entry = live(key); return entry === undefined ? null : JSON.parse(entry.json); },
        async set (key, value, options) { write(key, value, options); return true; },
        async delete (key) { return entries.delete(key); },
        async compareAndSwap (key, expected, value, options) {
          const entry = live(key);
          if (conflicts > 0) { conflicts--; return { ok: false, value: entry === undefined ? null : JSON.parse(entry.json) }; }
          if ((entry?.json ?? 'null') !== JSON.stringify(expected)) return { ok: false, value: entry === undefined ? null : JSON.parse(entry.json) };
          write(key, value, options);
          return { ok: true, value };
        }
      };
      const context = createContext({ Date: class extends Date { static now() { return now; } } });
      const sdk = new SyntheticModule(['kv'], function () { this.setExport('kv', kv); }, { context });
      const module = new SourceTextModule(await readFile(process.argv[1], 'utf8'), { context });
      await module.link(name => name === 'sdk' ? sdk : Promise.reject(new Error(name)));
      await module.evaluate();
      const { TelegramKvStorage } = module.namespace;
      const same = (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected));

      assert.throws(() => new TelegramKvStorage({ prefix: 'bad prefix' }), { name: 'TypeError' });
      assert.throws(() => new TelegramKvStorage({ prefix: 'ok', ttlMs: 2592000001 }), { name: 'TypeError' });

      const forever = new TelegramKvStorage({ prefix: 'sessions' });
      await forever.set('user:1:chat:-100', { count: 1, at: new Date(0), skip: undefined });
      same(await forever.get('user:1:chat:-100'), { count: 1, at: '1970-01-01T00:00:00.000Z' });
      same(writes.at(-1), { key: 'sessions:user:1:chat:-100', value: { value: { count: 1, at: '1970-01-01T00:00:00.000Z' } } });
      await forever.set('blank', undefined);
      assert.equal(await forever.has('blank'), true);
      assert.equal(await forever.get('blank'), undefined);
      assert.equal(await forever.has('missing'), false);
      await forever.touch('blank');
      assert.equal(writes.at(-1).key, 'sessions:blank');
      await forever.delete('blank');
      assert.equal(await forever.has('blank'), false);

      const expiring = new TelegramKvStorage({ prefix: 'flow', ttlMs: 1500 });
      await expiring.set('live', 1);
      assert.equal(writes.at(-1).ttl, 2);
      now += 1500;
      await expiring.touch('live');
      assert.equal(writes.at(-1).ttl, 2);
      now += 1500;
      assert.equal(await expiring.get('live'), 1);
      now += 500;
      assert.equal(await expiring.has('live'), false);
      const count = writes.length;
      await expiring.touch('live');
      assert.equal(writes.length, count);

      for (const value of [0, false, '', 'text', 3.5, null, [1, { a: 2 }], { nested: { deep: [true] } }]) {
        await forever.set('shape', value);
        same(await forever.get('shape'), value);
        assert.equal(await forever.has('shape'), true);
      }

      same(reads.at(-1), { consistent: true });
      const other = { get: kv.get, set: kv.set, delete: kv.delete, compareAndSwap: kv.compareAndSwap };
      const mirrored = new TelegramKvStorage({ prefix: 'cached', store: other });
      reads.length = 0;
      await mirrored.get('x');
      assert.equal(reads.length === 1 && reads[0] === undefined, true);
      const forced = new TelegramKvStorage({ prefix: 'cached', store: other, consistent: true });
      await forced.get('x');
      same(reads.at(-1), { consistent: true });

      const sliding = new TelegramKvStorage({ prefix: 'slide', ttlMs: 10000 });
      await sliding.set('k', { n: 1 });
      now += 9000;
      conflicts = 2;
      const before = writes.length;
      await sliding.touch('k');
      assert.equal(writes.length, before + 1);
      assert.equal(conflicts, 0);
      now += 9000;
      assert.equal(await sliding.has('k'), true);
      reads.length = 0;
      conflicts = 2;
      await sliding.touch('k');
      assert.equal(reads.length === 1 && reads[0] === undefined, true);
      conflicts = 100;
      await sliding.touch('k');
      assert.equal(conflicts, 97);
      conflicts = 0;

      assert.throws(() => new TelegramKvStorage({ prefix: '' }), { name: 'TypeError' });
      assert.throws(() => new TelegramKvStorage({ prefix: 'x'.repeat(65) }), { name: 'TypeError' });
      assert.throws(() => new TelegramKvStorage({ prefix: 'ok', ttlMs: -1 }), { name: 'TypeError' });
      assert.throws(() => new TelegramKvStorage({ prefix: 'ok', ttlMs: Number.NaN }), { name: 'TypeError' });
      await assert.rejects(forever.set('fn', () => 1), { name: 'TypeError' });

      await kv.set('flow:foreign', 'raw');
      await assert.rejects(expiring.get('foreign'), { name: 'TypeError' });
    `, outfile], { timeout: 30_000 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
