/**
 * Xoá sạch CSDL (theo DATABASE_URL trong .env) rồi tạo lại từ file schema + nạp dữ liệu demo.  [B]
 *   npm run db:reset
 * Dùng khi đổi sang bản có migration đã gộp (17/11/2026) hoặc muốn làm lại dữ liệu demo từ đầu.
 * KHÔNG chạy trên CSDL thật đang dùng: mọi dữ liệu sẽ mất.
 */
import 'dotenv/config';
import { execSync } from 'child_process';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Thiếu DATABASE_URL trong .env');
if (process.env.NODE_ENV === 'production') throw new Error('Không reset CSDL khi NODE_ENV=production');

const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
await client.end();
console.log('[db:reset] Đã xoá CSDL cũ:', url.replace(/:[^:@/]+@/, ':***@'));

execSync('npx node-pg-migrate up -m migrations --envPath .env -j sql --no-verbose', { stdio: 'inherit' });
execSync('node scripts/seed-demo.js', { stdio: 'inherit' });
