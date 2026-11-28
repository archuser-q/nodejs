/**
 * Lệnh khởi động backend trong Docker (Dockerfile gọi file này).  [B]
 *   1. chờ CSDL sẵn sàng
 *   2. tạo / cập nhật bảng theo migrations/
 *   3. CSDL chưa có tài khoản nào thì nạp dữ liệu demo (lần đầu, hoặc sau `docker compose down -v`)
 *   4. chạy backend
 * Viết bằng Node thay cho shell script để không lỗi xuống dòng CRLF khi clone repo trên Windows.
 */
import { spawnSync } from 'child_process';
import pg from 'pg';

const url = process.env.DATABASE_URL;

async function waitForDb() {
  for (let i = 1; i <= 30; i++) {
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      await c.end();
      return;
    } catch {
      console.log(`[docker] chờ CSDL... (${i})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error('Không kết nối được CSDL');
}

const run = (args) => {
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

async function userCount() {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const { rows } = await c.query('SELECT count(*)::int AS n FROM users');
  await c.end();
  return rows[0].n;
}

await waitForDb();
console.log('[docker] tạo / cập nhật bảng');
run(['node_modules/node-pg-migrate/bin/node-pg-migrate.js', 'up', '-m', 'migrations', '-j', 'sql', '--no-verbose']);
if ((await userCount()) === 0) {
  console.log('[docker] CSDL trống: nạp dữ liệu demo');
  run(['scripts/seed-demo.js']);
}
await import('../src/server.js');
