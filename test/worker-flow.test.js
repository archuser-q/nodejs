/**
 * Kiểm thử tích hợp App Thợ + bộ điều phối ghép cặp trên PostgreSQL/PostGIS thật,
 * đi qua đúng API của app thợ, app khách và web quản trị.  [B]
 *   npm test   (tạo lại CSDL test thonhanh_test rồi chạy toàn bộ)
 */
import './env.js';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';
import * as h from './helpers.js';
import { pool } from '../src/config/db.js';
import { findCandidates } from '../src/services/matching/candidate.js';

const { api, sql, off } = h;
let BASE;
let C; // id danh mục / dịch vụ
let ADMIN;

before(async () => {
  BASE = await h.start();
});
after(async () => {
  await h.stop();
});

const reset = async () => {
  C = await h.reset();
  ADMIN = await h.adminCookie();
};

const status = (r, code) => assert.equal(r.status, code, JSON.stringify(r.body));
// Bắt đầu sửa: app gửi kèm xác nhận đã kiểm tra an toàn điện
const advance = (w, id, st, safety = true) =>
  api('POST', `/api/worker/orders/${id}/status`, { token: w.token, body: { status: st, safety_confirmed: st === 'in_progress' ? safety : undefined } });
const job = async (w, id) => (await api('GET', `/api/worker/orders/${id}`, { token: w.token })).body;
const myJobs = async (w, group = 'history') => (await api('GET', `/api/worker/orders?group=${group}`, { token: w.token })).body;
const myMe = async (w) => (await api('GET', '/api/worker/me', { token: w.token })).body;
const addDoc = async (w, type) => api('POST', '/api/worker/documents', { token: w.token, body: { doc_type: type, file_url: await h.upload(w.token) } });
const lastNotification = async (userId) =>
  (await sql('SELECT title, body, type, data FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [userId]))[0];
const socket = (token) =>
  new Promise((resolve, reject) => {
    const s = ioClient(BASE, { auth: { token }, transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });

// ═════════════════════════════════════════════════════════════════════════
describe('Đăng nhập & tài khoản', () => {
  beforeEach(() => reset());

  test('đăng ký bằng email, đăng nhập bằng email / SĐT, chặn sai vai trò, đổi mật khẩu', async () => {
    const w = await h.registerWorker('Thợ Một');
    status(await api('POST', '/api/worker/auth/register', { body: { full_name: 'X', email: w.email, password: h.WORKER_PW } }), 400); // họ tên quá ngắn
    status(await api('POST', '/api/worker/auth/register', { body: { full_name: 'Thợ Hai', email: w.email.toUpperCase(), password: h.WORKER_PW } }), 409);
    // mật khẩu: ≥ 8 ký tự, có cả chữ và số, không quá phổ biến (không bắt chữ hoa / ký tự đặc biệt)
    const reg = (password) => api('POST', '/api/worker/auth/register', { body: { full_name: 'Thợ Hai', email: `pw.${Math.random()}@b.vn`, password } });
    assert.match((await reg('ab1')).body.message, /tối thiểu 8/);
    assert.match((await reg('abcdefgh')).body.message, /chữ và số/);
    assert.match((await reg('12345678')).body.message, /chữ và số/);
    assert.match((await reg('Matkhau123')).body.message, /phổ biến/);
    status(await reg('đèn2026led'), 201); // chữ có dấu vẫn tính là chữ

    const login = await api('POST', '/api/worker/auth/login', { body: { identifier: w.email, password: h.WORKER_PW } });
    status(login, 200);
    assert.ok(login.body.token && login.body.user.role === 'worker');
    status(await api('POST', '/api/worker/auth/login', { body: { identifier: w.email, password: 'sai-mat-khau' } }), 401);

    const p = h.phone();
    status(await api('PATCH', '/api/worker/profile', { token: w.token, body: { phone: p } }), 200);
    status(await api('POST', '/api/worker/auth/login', { body: { identifier: p, password: h.WORKER_PW } }), 200);

    // tài khoản khách không dùng app thợ và ngược lại
    const c = await h.customer();
    const r = await api('POST', '/api/worker/auth/login', { body: { identifier: (await sql('SELECT phone FROM users WHERE id = $1', [c.id]))[0].phone, password: '12345678' } });
    status(r, 403);
    assert.match(r.body.message, /khách hàng/);
    status(await api('GET', '/api/worker/me', { token: c.token }), 403);
    status(await api('GET', '/api/customer/orders', { token: w.token }), 403);
    status(await api('GET', '/api/worker/me'), 401);

    assert.equal((await api('GET', '/api/worker/me', { token: w.token })).body.user.email, w.email);
    status(await api('POST', '/api/worker/auth/change-password', { token: w.token, body: { old_password: 'sai', new_password: 'daydien99' } }), 400);
    status(await api('POST', '/api/worker/auth/change-password', { token: w.token, body: { old_password: h.WORKER_PW, new_password: 'abcdefgh' } }), 400); // thiếu số
    status(await api('POST', '/api/worker/auth/change-password', { token: w.token, body: { old_password: h.WORKER_PW, new_password: 'daydien99' } }), 200);
    status(await api('POST', '/api/worker/auth/login', { body: { identifier: w.email, password: 'daydien99' } }), 200);
  });

  test('quên mật khẩu: mã 6 số qua email, chỉ cho tài khoản thợ', async () => {
    const w = await h.registerWorker();
    const f = await api('POST', '/api/worker/auth/forgot-password', { body: { email: w.email } });
    status(f, 200);
    assert.match(f.body.debug_code, /^\d{6}$/); // chưa cấu hình SMTP: máy chủ dev trả mã để thử
    status(await api('POST', '/api/worker/auth/reset-password', { body: { email: w.email, code: '000000', new_password: 'daydien88' } }), 400);
    status(await api('POST', '/api/worker/auth/reset-password', { body: { email: w.email, code: f.body.debug_code, new_password: 'daydien88' } }), 200);
    status(await api('POST', '/api/worker/auth/login', { body: { identifier: w.email, password: 'daydien88' } }), 200);
    // email của tài khoản khách: app thợ không gửi mã
    const c = await h.customer();
    const ce = (await sql('SELECT email FROM users WHERE id = $1', [c.id]))[0].email;
    if (ce) assert.equal((await api('POST', '/api/worker/auth/forgot-password', { body: { email: ce } })).body.debug_code, undefined);
  });

  test('các API đã bỏ khi rút gọn trả 404', async () => {
    const w = await h.registerWorker();
    const removed = [
      ['POST', '/auth/google'], ['POST', '/auth/facebook'], ['GET', '/auth/providers'], ['POST', '/device-tokens'],
      ['GET', '/performance'], ['GET', '/reports'], ['POST', '/reports'],
    ];
    for (const [method, path] of removed) status(await api(method, `/api/worker${path}`, { token: w.token, body: method === 'GET' ? undefined : {} }), 404);
    for (const path of ['/api/admin/matching-config', '/api/admin/dispatch/status']) status(await api('GET', path, { cookie: ADMIN }), 404);
  });

  test('tải ảnh: chỉ nhận ảnh thật, cần đăng nhập, phục vụ lại qua /media', async () => {
    const w = await h.registerWorker();
    const url = await h.upload(w.token);
    assert.match(url, /\/media\/\d{4}\/\d{2}\/[0-9a-f]{32}\.jpg$/);
    const got = await fetch(url.replace(/^https?:\/\/[^/]+/, BASE));
    assert.equal(got.status, 200);
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('not an image at all')], { type: 'image/jpeg' }), 'x.jpg');
    status(await api('POST', '/api/uploads', { token: w.token, form }), 400);
    status(await api('POST', '/api/uploads', { form: new FormData() }), 401);
  });
});

// ═════════════════════════════════════════════════════════════════════════
describe('Hồ sơ & xác minh', () => {
  beforeEach(() => reset());

  test('thiếu gì báo nấy, gửi hồ sơ, admin từ chối thì tải lại đúng giấy đó và gửi lại', async () => {
    const w = await h.registerWorker('Lê Văn Mới');
    let me = await myMe(w);
    assert.deepEqual(me.onboarding.missing, [
      'Thêm số điện thoại liên hệ', 'Chọn ít nhất 1 nhóm dịch vụ nhận làm', 'Tải lên CCCD mặt trước', 'Tải lên CCCD mặt sau', 'Tải lên ảnh chân dung',
    ]);
    assert.equal(me.onboarding.can_submit, false);
    status(await api('POST', '/api/worker/verification/submit', { token: w.token }), 400);
    // chưa duyệt vẫn vào app được, chỉ không bật nhận đơn được; câu báo nói rõ phải làm gì
    const off1 = await api('PATCH', '/api/worker/availability', { token: w.token, body: { online: true, latitude: 21, longitude: 105 } });
    status(off1, 400);
    assert.match(off1.body.message, /chưa gửi hồ sơ/);
    assert.equal((await api('GET', '/api/worker/home', { token: w.token })).body.review_state, 'not_submitted');

    await api('PATCH', '/api/worker/profile', { token: w.token, body: { phone: h.phone(), bio: 'Thợ điện 5 năm', experience_years: 6 } });
    status(await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [99999] } }), 400);
    status(await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [] } }), 400);
    const sk = await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [C.CAT, C.CAT2] } });
    status(sk, 200);
    assert.deepEqual(sk.body.map((x) => x.category_name), ['Sửa chữa điện', 'Đi dây & tủ điện']);
    // màn Nhóm dịch vụ: các việc cụ thể của từng nhóm
    const svcs = (await api('GET', '/api/worker/catalog/services')).body;
    assert.ok(svcs.some((x) => x.category_id === C.CAT && x.name && x.base_price > 0));
    status(await api('POST', '/api/worker/documents', { token: w.token, body: { doc_type: 'id_card_front', file_url: 'ftp://x' } }), 400);
    for (const t of ['id_card_front', 'id_card_back', 'portrait', 'certificate']) status(await addDoc(w, t), 201);
    // tải lại cùng loại bắt buộc: thay ảnh, mỗi loại vẫn 1 ảnh; chứng chỉ không bắt buộc, xoá được
    status(await addDoc(w, 'portrait'), 201);
    me = await myMe(w);
    assert.deepEqual(me.documents.map((d) => d.doc_type).sort(), ['certificate', 'id_card_back', 'id_card_front', 'portrait']);
    const cert = me.documents.find((d) => d.doc_type === 'certificate');
    status(await api('DELETE', `/api/worker/documents/${cert.id}`, { token: w.token }), 200);
    me = await myMe(w);
    assert.equal(me.documents.length, 3);
    assert.deepEqual(me.onboarding.missing, []);
    assert.equal(me.onboarding.can_submit, true);

    const sub = await api('POST', '/api/worker/verification/submit', { token: w.token });
    status(sub, 200);
    assert.equal(sub.body.profile.review_state, 'pending');
    assert.equal(sub.body.onboarding.can_submit, false);
    status(await api('POST', '/api/worker/verification/submit', { token: w.token }), 400); // đã gửi rồi
    // admin được báo có hồ sơ chờ duyệt
    assert.equal((await sql("SELECT COUNT(*)::int AS n FROM notifications WHERE type = 'worker_verification'"))[0].n, 1);
    const pend = await api('PATCH', '/api/worker/availability', { token: w.token, body: { online: true, latitude: 21, longitude: 105 } });
    assert.match(pend.body.message, /chờ quản trị viên duyệt/);

    // Web quản trị từ chối riêng CCCD mặt trước rồi từ chối cả hồ sơ -> thợ được báo, thấy lý do
    const front = sub.body.documents.find((d) => d.doc_type === 'id_card_front');
    status(await api('PATCH', `/api/admin/workers/${w.id}/documents/${front.id}`, { cookie: ADMIN, body: { status: 'rejected', reject_reason: 'Ảnh bị mờ' } }), 200);
    status(await api('PATCH', `/api/admin/workers/${w.id}/verification`, { cookie: ADMIN, body: { status: 'rejected', note: 'CCCD mặt trước chưa đạt' } }), 200);
    assert.equal((await lastNotification(w.id)).type, 'verification');
    me = await myMe(w);
    assert.equal(me.profile.review_state, 'rejected');
    assert.equal(me.profile.verification_note, 'CCCD mặt trước chưa đạt');
    const byType = Object.fromEntries(me.documents.map((d) => [d.doc_type, [d.status, d.reject_reason]]));
    assert.deepEqual(byType, { id_card_front: ['rejected', 'Ảnh bị mờ'], id_card_back: ['pending', null], portrait: ['pending', null] });
    assert.deepEqual(me.onboarding.missing, ['Tải lại CCCD mặt trước']); // chỉ phải tải lại đúng giấy bị từ chối
    const rej = await api('PATCH', '/api/worker/availability', { token: w.token, body: { online: true, latitude: 21, longitude: 105 } });
    assert.match(rej.body.message, /chưa được duyệt: CCCD mặt trước chưa đạt/);
    // admin không duyệt được khi còn giấy bắt buộc chưa hợp lệ
    status(await api('PATCH', `/api/admin/workers/${w.id}/verification`, { cookie: ADMIN, body: { status: 'approved' } }), 400);
    await api('POST', '/api/worker/documents', { token: w.token, body: { doc_type: 'id_card_front', file_url: await h.upload(w.token) } });
    status(await api('POST', '/api/worker/verification/submit', { token: w.token }), 200);
    status(await api('PATCH', `/api/admin/workers/${w.id}/verification`, { cookie: ADMIN, body: { status: 'approved' } }), 200);
    assert.equal((await api('GET', '/api/worker/me', { token: w.token })).body.profile.review_state, 'approved');
    // bật nhận đơn cần vị trí
    status(await api('PATCH', '/api/worker/availability', { token: w.token, body: { online: true } }), 400);
    const on = await api('PATCH', '/api/worker/availability', { token: w.token, body: { online: true, latitude: 21.03, longitude: 105.85 } });
    status(on, 200);
    assert.equal(on.body.availability, 'online');
  });

  test('hồ sơ đã duyệt: gửi ảnh mới được, ảnh cũ còn hiệu lực tới khi admin duyệt ảnh mới', async () => {
    const w = await h.readyWorker(ADMIN, { name: 'Thợ Cũ' });
    let me = await myMe(w);
    assert.ok(me.documents.every((d) => d.status === 'approved'));
    const oldFront = me.documents.find((d) => d.doc_type === 'id_card_front');
    // ảnh bắt buộc đã duyệt: không xoá được, chỉ thay
    const del = await api('DELETE', `/api/worker/documents/${oldFront.id}`, { token: w.token });
    status(del, 400);
    assert.match(del.body.message, /chỉ thay được/);
    status(await addDoc(w, 'id_card_front'), 201);
    status(await addDoc(w, 'id_card_front'), 201); // gửi lại: thay ảnh mới, không sinh thêm dòng
    me = await myMe(w);
    const fronts = me.documents.filter((d) => d.doc_type === 'id_card_front');
    assert.deepEqual(fronts.map((d) => d.status), ['pending', 'approved']);
    // thợ vẫn hoạt động bình thường trong lúc chờ
    assert.equal(me.profile.review_state, 'approved');
    assert.equal((await api('GET', '/api/worker/home', { token: w.token })).body.availability, 'online');
    assert.equal((await lastNotification((await sql("SELECT id FROM users WHERE role = 'admin' LIMIT 1"))[0].id)).title, 'Thợ cập nhật giấy tờ');
    // web quản trị: ảnh mới là bản hiện tại, ảnh cũ là "Bản cũ"; duyệt ảnh mới thì ảnh cũ bị xoá
    const docs = (await api('GET', `/api/admin/workers/${w.id}`, { cookie: ADMIN })).body.documents.filter((d) => d.doc_type === 'id_card_front');
    assert.deepEqual(docs.map((d) => [d.status, d.is_current]), [['pending', true], ['approved', false]]);
    status(await api('PATCH', `/api/admin/workers/${w.id}/documents/${fronts[0].id}`, { cookie: ADMIN, body: { status: 'approved' } }), 200);
    me = await myMe(w);
    assert.deepEqual(me.documents.filter((d) => d.doc_type === 'id_card_front').map((d) => [d.id, d.status]), [[fronts[0].id, 'approved']]);
    // chứng chỉ: thêm / xoá được cả khi đã duyệt, tối đa 5
    for (let i = 0; i < 5; i++) status(await addDoc(w, 'certificate'), 201);
    status(await addDoc(w, 'certificate'), 400);
    const c1 = (await myMe(w)).documents.find((d) => d.doc_type === 'certificate');
    status(await api('DELETE', `/api/worker/documents/${c1.id}`, { token: w.token }), 200);
  });

  test('admin tắt nhóm dịch vụ thợ đang nhận: nhóm đó biến mất khỏi hồ sơ, thợ vẫn lưu được các nhóm còn lại', async () => {
    const w = await h.registerWorker();
    status(await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [C.CAT, C.CAT2] } }), 200);
    status(await api('PATCH', `/api/admin/categories/${C.CAT2}`, { cookie: ADMIN, body: { is_active: false } }), 200);
    // hồ sơ chỉ còn nhóm đang bật -> app không gửi nhóm đã tắt lên khi Lưu
    assert.deepEqual((await myMe(w)).skills.map((s) => s.category_id), [C.CAT]);
    status(await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [C.CAT] } }), 200);
    assert.deepEqual((await sql('SELECT category_id FROM worker_skills WHERE worker_id = $1', [w.id])).map((r) => Number(r.category_id)), [C.CAT]);
    // nhóm còn bật nhưng admin tắt hết dịch vụ trong nhóm: cũng không tính là nhóm đang nhận
    status(await api('PATCH', `/api/admin/services/${C.SVC}`, { cookie: ADMIN, body: { is_active: false } }), 200);
    const me = await myMe(w);
    assert.deepEqual([me.skills.length, me.onboarding.has_skills], [0, false]);
  });

  test('hồ sơ đang chờ duyệt mà xoá ảnh bắt buộc: phải gửi lại hồ sơ', async () => {
    const w = await h.registerWorker();
    await api('PATCH', '/api/worker/profile', { token: w.token, body: { phone: h.phone() } });
    await api('PUT', '/api/worker/skills', { token: w.token, body: { category_ids: [C.CAT] } });
    for (const t of ['id_card_front', 'id_card_back', 'portrait']) await addDoc(w, t);
    status(await api('POST', '/api/worker/verification/submit', { token: w.token }), 200);
    const back = (await myMe(w)).documents.find((d) => d.doc_type === 'id_card_back');
    status(await api('DELETE', `/api/worker/documents/${back.id}`, { token: w.token }), 200);
    const me = await myMe(w);
    assert.deepEqual([me.profile.review_state, me.onboarding.missing], ['not_submitted', ['Tải lên CCCD mặt sau']]);
  });
});

// ═════════════════════════════════════════════════════════════════════════
describe('Luồng đơn đầy đủ', () => {
  beforeEach(() => reset());

  test('lời mời -> nhận -> đi -> đến -> báo giá phát sinh (trước khi sửa) -> sửa -> ảnh -> xong -> khách trả online -> ví -> đánh giá -> rút tiền', async () => {
    const w1 = await h.readyWorker(ADMIN, { name: 'Thợ Một', at: off(0.5, 0), rating: [4.8, 20] });
    const w2 = await h.readyWorker(ADMIN, { name: 'Thợ Hai', at: off(1.5, 0), rating: [4.0, 5] });
    const cus = await h.customer('Nguyễn Thị Hoa');
    const oid = await h.order(cus, C.SVC);

    // mỗi đơn mời 1 thợ: thợ điểm phù hợp cao nhất (gần hơn + đánh giá cao hơn)
    const o1 = await h.offer(w1);
    assert.ok(o1 && o1.order_id === oid);
    assert.equal(await h.offer(w2), null);
    assert.ok(o1.match_score > 0.8);
    assert.equal(o1.customer_name, 'Hoa'); // chưa nhận: chỉ thấy tên gọi
    assert.equal(o1.estimated_earning, 250000 - 37500);
    assert.ok(o1.expires_in_seconds > 0 && o1.expires_in_seconds <= 60 && o1.timeout_seconds === 60);
    let c = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.equal(c.status, 'matching');
    assert.equal(c.searching.offers_sent, 1);
    assert.ok(new Date(c.searching.deadline_at) > new Date());

    const acc = await api('POST', `/api/worker/offers/${o1.id}/accept`, { token: w1.token });
    status(acc, 200);
    assert.deepEqual([acc.body.status, acc.body.customer_name, acc.body.next_status], ['accepted', 'Nguyễn Thị Hoa', 'on_the_way']);
    assert.ok(acc.body.customer.phone); // đã nhận đơn: thấy số điện thoại khách
    status(await api('POST', `/api/worker/offers/${o1.id}/accept`, { token: w1.token }), 409);
    const home = (await api('GET', '/api/worker/home', { token: w1.token })).body;
    assert.equal(home.availability, 'busy');
    assert.equal(home.active_job.id, oid);
    c = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.equal(c.status, 'accepted');
    assert.equal(c.worker.id, w1.id);

    // nhảy bước bị chặn; chưa đến nơi thì chưa báo giá phát sinh được
    status(await advance(w1, oid, 'arrived'), 400);
    status(await api('POST', `/api/worker/orders/${oid}/extra-quotes`, { token: w1.token, body: { description: 'Thay ổ cắm', amount: 50000 } }), 400);
    for (const st of ['on_the_way', 'arrived']) {
      const r = await advance(w1, oid, st);
      status(r, 200);
      assert.equal(r.body.status, st);
    }
    status(await advance(w1, oid, 'arrived'), 409);

    // vị trí khi đang làm đơn: khách theo dõi được
    const [lat, lng] = off(0.1, 0.1);
    status(await api('PATCH', '/api/worker/location', { token: w1.token, body: { latitude: lat, longitude: lng } }), 200);
    const tr = (await api('GET', `/api/customer/orders/${oid}/tracking`, { token: cus.token })).body;
    assert.ok(Math.abs(tr.worker_lat - lat) < 1e-9);

    // ảnh trước khi sửa; ảnh sau chưa được thêm khi chưa sửa
    status(await api('POST', `/api/worker/orders/${oid}/photos`, { token: w1.token, body: { kind: 'before', urls: [await h.upload(w1.token)] } }), 201);
    status(await api('POST', `/api/worker/orders/${oid}/photos`, { token: w1.token, body: { kind: 'after', urls: [await h.upload(w1.token)] } }), 400);
    // đã đến nơi, xem hiện trạng -> báo giá phát sinh (nội dung + số tiền) TRƯỚC khi sửa
    const qr = await api('POST', `/api/worker/orders/${oid}/extra-quotes`, { token: w1.token, body: { description: 'Thay dây điện 10m', amount: 120000 } });
    status(qr, 201);
    assert.deepEqual([qr.body.has_pending_quote, qr.body.can_quote], [true, false]);
    status(await api('POST', `/api/worker/orders/${oid}/extra-quotes`, { token: w1.token, body: { description: 'Thêm nữa', amount: 1000 } }), 400);
    // khách chưa trả lời thì chưa bắt đầu sửa được
    const wait = await advance(w1, oid, 'in_progress');
    status(wait, 400);
    assert.match(wait.body.message, /chờ khách trả lời/);
    const qid = qr.body.extra_quotes[0].id;
    const ap = await api('POST', `/api/customer/orders/${oid}/quotes/${qid}/approve`, { token: cus.token });
    status(ap, 200);
    assert.equal(ap.body.total_amount, 370000);
    // khách đã đồng ý 1 báo giá -> không báo thêm được nữa
    status(await api('POST', `/api/worker/orders/${oid}/extra-quotes`, { token: w1.token, body: { description: 'Thêm nữa', amount: 1000 } }), 400);
    // chưa xác nhận kiểm tra an toàn điện thì chưa bắt đầu sửa được
    const unsafe = await advance(w1, oid, 'in_progress', false);
    status(unsafe, 400);
    assert.match(unsafe.body.message, /an toàn điện/);
    const working = await advance(w1, oid, 'in_progress');
    status(working, 200);
    assert.deepEqual([working.body.status, working.body.can_quote, working.body.needs_after_photo], ['in_progress', false, true]);
    assert.ok(working.body.safety_checked_at);

    // chưa có ảnh sau -> chưa xong được
    const noPhoto = await advance(w1, oid, 'completed');
    status(noPhoto, 400);
    assert.match(noPhoto.body.message, /ảnh/);
    await api('POST', `/api/worker/orders/${oid}/photos`, { token: w1.token, body: { kind: 'after', urls: [await h.upload(w1.token), await h.upload(w1.token)] } });
    const done = await advance(w1, oid, 'completed');
    status(done, 200);
    assert.deepEqual([done.body.total_amount, done.body.estimated_earning, done.body.paid], [370000, 314500, false]);
    assert.deepEqual([done.body.awaiting_payment, done.body.amount_due], [true, 370000]);
    assert.deepEqual(done.body.photos.map((p) => p.kind), ['before', 'after', 'after']);
    assert.equal((await api('GET', '/api/worker/home', { token: w1.token })).body.availability, 'online');
    c = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.deepEqual([c.status, c.can_pay], ['completed', true]);

    // chưa trả tiền đơn này thì khách chưa đặt được đơn mới; không nhận tiền mặt
    const blocked = await api('POST', '/api/customer/orders', { token: cus.token, body: { service_id: C.SVC, address_id: cus.addressId } });
    status(blocked, 400);
    assert.match(blocked.body.message, /chưa thanh toán đơn/);
    const cashTry = await api('POST', `/api/customer/orders/${oid}/payments`, { token: cus.token, body: { method: 'cash' } });
    status(cashTry, 400);
    assert.match(cashTry.body.message, /không nhận tiền mặt/);
    // khách trả MoMo (sandbox) -> ví thợ cộng phần thực nhận (đã trừ 15%)
    const pay = await api('POST', `/api/customer/orders/${oid}/payments`, { token: cus.token, body: { method: 'momo' } });
    status(pay, 201);
    status(await api('POST', `/api/customer/payments/${pay.body.id}/sandbox-confirm`, { token: cus.token }), 200);
    const paid = await job(w1, oid);
    assert.deepEqual([paid.paid, paid.payment_method, paid.net_earning, paid.earning.commission_amount], [true, 'momo', 314500, 55500]);
    const payNote = await lastNotification(w1.id);
    assert.equal(payNote.type, 'payment');
    assert.match(payNote.body, /khách trả 370\.000đ qua MoMo, \+314\.500đ vào ví/);
    const wallet = (await api('GET', '/api/worker/wallet', { token: w1.token })).body;
    assert.equal(wallet.balance, 314500);
    const today = (await api('GET', '/api/worker/earnings/summary?period=today', { token: w1.token })).body;
    assert.deepEqual([today.totals.orders, today.totals.gross, today.totals.commission, today.totals.net], [1, 370000, 55500, 314500]);
    const earned = (await api('GET', '/api/worker/earnings', { token: w1.token })).body;
    assert.deepEqual([earned.total, earned.items[0].net_amount], [1, 314500]);
    c = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.equal(c.can_pay, false);

    // khách đánh giá -> thợ thấy ở danh sách đơn, chi tiết đơn, màn Đánh giá, hồ sơ; có thông báo
    status(await api('POST', `/api/customer/orders/${oid}/review`, { token: cus.token, body: { rating: 5, comment: 'Thợ nhiệt tình' } }), 201);
    assert.equal((await myJobs(w1, 'completed')).items.find((x) => x.id === oid).rating, 5);
    assert.equal((await job(w1, oid)).review.comment, 'Thợ nhiệt tình');
    const rv = (await api('GET', '/api/worker/reviews', { token: w1.token })).body;
    assert.deepEqual([rv.total, rv.items[0].customer_name, rv.summary.distribution['5']], [1, 'Hoa', 1]);
    const notes = (await api('GET', '/api/worker/notifications', { token: w1.token })).body;
    assert.ok(notes.total >= 2);
    assert.ok(notes.items.filter((n) => !n.is_read).length >= 2); // app tự đếm số chưa đọc từ danh sách
    status(await api('PATCH', '/api/worker/notifications/read-all', { token: w1.token }), 200);
    assert.ok((await api('GET', '/api/worker/notifications', { token: w1.token })).body.items.every((n) => n.is_read));
    const me1 = (await api('GET', '/api/worker/me', { token: w1.token })).body;
    assert.deepEqual([me1.profile.rating_count, Number(me1.profile.rating_avg), me1.profile.total_jobs], [1, 5, 1]);

    // chat với khách (dùng chung bảng messages với app khách), kể cả ảnh
    status(await api('POST', `/api/worker/orders/${oid}/messages`, { token: w1.token, body: { content: 'Em đã sửa xong ạ' } }), 201);
    const img = await api('POST', `/api/worker/orders/${oid}/messages`, { token: w1.token, body: { image_url: await h.upload(w1.token) } });
    status(img, 201);
    assert.equal(img.body.is_mine, true);
    const msgs = (await api('GET', `/api/customer/orders/${oid}/messages`, { token: cus.token })).body;
    assert.equal(msgs.length, 2);
    await api('POST', `/api/customer/orders/${oid}/messages`, { token: cus.token, body: { content: 'Cảm ơn anh' } });
    assert.equal((await myJobs(w1)).items[0].unread_messages, 1);
    await api('POST', `/api/worker/orders/${oid}/messages/read`, { token: w1.token });
    assert.equal((await myJobs(w1)).items[0].unread_messages, 0);

    // rút tiền: cần ngân hàng, tối thiểu 50.000đ, không vượt số dư; trừ ví và thành công ngay (giả lập chuyển khoản)
    status(await api('POST', '/api/worker/wallet/withdrawals', { token: w1.token, body: { amount: 100000 } }), 400); // chưa có ngân hàng
    const bank = await api('PUT', '/api/worker/bank-account', { token: w1.token, body: { bank_name: 'Vietcombank', account_number: '0123 456 789', account_holder: 'thợ một' } });
    status(bank, 200);
    assert.deepEqual([bank.body.account_number, bank.body.account_holder], ['0123456789', 'THỢ MỘT']);
    status(await api('POST', '/api/worker/wallet/withdrawals', { token: w1.token, body: { amount: 400000 } }), 400); // vượt số dư
    status(await api('POST', '/api/worker/wallet/withdrawals', { token: w1.token, body: { amount: 30000 } }), 400); // dưới tối thiểu
    const wd = await api('POST', '/api/worker/wallet/withdrawals', { token: w1.token, body: { amount: 200000 } });
    status(wd, 201);
    assert.equal(wd.body.status, 'completed');
    assert.match(wd.body.transaction_code, /^SANDBOX-WD-/);
    assert.equal((await api('GET', '/api/worker/wallet', { token: w1.token })).body.balance, 114500);
    // lịch sử ví 3 tab: Toàn bộ / Tiền vào / Tiền rút; dòng rút kèm mã giao dịch
    const kinds = async (kind) => (await api('GET', `/api/worker/wallet/transactions?kind=${kind}`, { token: w1.token })).body.items.map((t) => t.type);
    assert.deepEqual(await kinds('all'), ['withdraw', 'earning']);
    assert.deepEqual(await kinds('in'), ['earning']);
    assert.deepEqual(await kinds('out'), ['withdraw']);
    status(await api('GET', '/api/worker/wallet/transactions?kind=abc', { token: w1.token }), 400);
    const out = (await api('GET', '/api/worker/wallet/transactions?kind=out', { token: w1.token })).body.items[0];
    assert.equal(out.transaction_code, wd.body.transaction_code);
    // thông báo "Rút tiền thành công"
    assert.ok((await api('GET', '/api/worker/notifications', { token: w1.token })).body.items.some((n) => n.title === 'Rút tiền thành công'));
    // web admin chỉ xem lịch sử rút tiền, không còn duyệt / từ chối
    const list = (await api('GET', '/api/admin/withdrawals', { cookie: ADMIN })).body;
    assert.deepEqual([list.total, list.items[0].status], [1, 'completed']);
    status(await api('POST', `/api/admin/withdrawals/${wd.body.id}/approve`, { cookie: ADMIN, body: {} }), 404);
    status(await api('GET', '/api/worker/wallet/withdrawals', { token: w1.token }), 404);
    // đã trả xong thì đặt đơn mới được
    status(await api('POST', '/api/customer/orders', { token: cus.token, body: { service_id: C.SVC, address_id: cus.addressId } }), 201);
  });

  test('2 lệnh rút cùng lúc không vượt số dư', async () => {
    const w = await h.registerWorker();
    await api('PUT', '/api/worker/bank-account', { token: w.token, body: { bank_name: 'ACB', account_number: '123456789', account_holder: 'Nguyen Van A' } });
    await sql('UPDATE workers SET wallet_balance = 400000 WHERE user_id = $1', [w.id]); // như đã nhận tiền 1 đơn
    const both = await Promise.all([1, 2].map(() => api('POST', '/api/worker/wallet/withdrawals', { token: w.token, body: { amount: 300000 } })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 400]);
    assert.equal((await api('GET', '/api/worker/wallet', { token: w.token })).body.balance, 100000);
  });
});

// ═════════════════════════════════════════════════════════════════════════
describe('Bộ điều phối', () => {
  beforeEach(() => reset());

  test('bước lọc: đúng nhóm nghề, trong bán kính 10 km, vị trí còn mới, không bận', async () => {
    const dien = await h.readyWorker(ADMIN, { name: 'Thợ Sửa Chữa', at: off(1, 0) });
    const tuDien = await h.readyWorker(ADMIN, { name: 'Thợ Tủ Điện', at: off(0.2, 0), categories: [C.CAT2] });
    const far = await h.readyWorker(ADMIN, { name: 'Thợ Ở Xa', at: off(12, 0) });
    const stale = await h.readyWorker(ADMIN, { name: 'Thợ Mất GPS', at: off(0.5, 0) });
    await sql("UPDATE workers SET location_updated_at = NOW() - interval '30 minutes' WHERE user_id = $1", [stale.id]);
    const cus = await h.customer();
    const oid = await h.order(cus, C.SVC);
    assert.equal((await h.offer(dien)).order_id, oid);
    for (const w of [tuDien, far, stale]) assert.equal(await h.offer(w), null);
    const oid2 = await h.order(cus, C.SVC2);
    assert.equal((await h.offer(tuDien)).order_id, oid2);

    // thợ đang có việc (bận) không được mời đơn mới; xong việc thì được mời lại
    await api('POST', `/api/worker/offers/${(await h.offer(dien)).id}/accept`, { token: dien.token });
    const cus2 = await h.customer('Khách 2');
    const oid3 = await h.order(cus2, C.SVC);
    assert.equal(await h.offer(dien), null);
    assert.deepEqual(await findCandidates(pool, oid3), []); // thợ duy nhất trong vùng đang bận
    status(await api('POST', `/api/customer/orders/${oid}/cancel`, { token: cus.token, body: { reason: 'Không cần nữa' } }), 200);
    await h.tick();
    assert.equal((await h.offer(dien)).order_id, oid3);
  });

  test('tiêu chí Tin cậy (phần số sao): thợ mới 1 lượt 5 sao không vượt thợ cũ nhiều lượt tốt; chưa có đánh giá tính như 4 sao', async () => {
    // cùng khoảng cách, cùng kinh nghiệm: chỉ khác đánh giá
    const fresh = await h.readyWorker(ADMIN, { name: 'Thợ Mới 1 Đánh Giá', at: off(1, 0), rating: [5, 1] });
    const vet = await h.readyWorker(ADMIN, { name: 'Thợ Cũ Nhiều Đánh Giá', at: off(1, 0), rating: [4.8, 100] });
    const none = await h.readyWorker(ADMIN, { name: 'Thợ Chưa Có Đánh Giá', at: off(1, 0) });
    const cus = await h.customer();
    const oid = await h.order(cus, C.SVC, { tick: false });
    const by = Object.fromEntries((await findCandidates(pool, oid)).map((c) => [Number(c.id), c]));
    assert.deepEqual([by[vet.id].rating_count, by[fresh.id].rating_count, by[none.id].rating_count], [100, 1, 0]);
    // (5×4 + 5) / 6 = 4,17 sao  <  (5×4 + 480) / 105 = 4,76 sao; chưa có đánh giá = 4 sao
    await h.tick();
    assert.equal((await h.offer(vet)).order_id, oid);
    assert.equal(await h.offer(fresh), null);
    assert.equal(await h.offer(none), null);
  });

  test('tiêu chí Kinh nghiệm: đếm đơn đã hoàn thành cùng nhóm dịch vụ, số năm thợ tự khai không ảnh hưởng', async () => {
    const claim = await h.readyWorker(ADMIN, { name: 'Thợ Khai 30 Năm', at: off(1, 0), years: 30 });
    const doer = await h.readyWorker(ADMIN, { name: 'Thợ Đã Làm 4 Đơn', at: off(1, 0), years: 0 });
    const cus = await h.customer();
    const past = await h.customer('Khách cũ');
    // 4 đơn đã xong của "doer" (của khách khác): 3 đơn cùng nhóm với đơn mới, 1 đơn nhóm khác (không tính)
    for (const [i, svc] of [C.SVC, C.SVC, C.SVC, C.SVC2].entries()) {
      await sql(
        `INSERT INTO orders (code, customer_id, worker_id, service_id, address_text, location, status, estimated_price, completed_at, created_at)
         VALUES ($1, $2, $3, $4, 'Địa chỉ cũ', ST_GeogFromText('SRID=4326;POINT(105.85 21.02)'), 'completed', 200000,
                 NOW() - interval '3 days', NOW() - interval '3 days')`,
        [`KN${doer.id}-${i}`, past.id, doer.id, svc],
      );
    }
    const oid = await h.order(cus, C.SVC, { tick: false });
    const by = Object.fromEntries((await findCandidates(pool, oid)).map((c) => [Number(c.id), c]));
    assert.deepEqual([by[doer.id].jobs_in_category, by[claim.id].jobs_in_category], [3, 0]);
    await h.tick();
    assert.equal((await h.offer(doer)).order_id, oid);
    assert.equal(await h.offer(claim), null);
  });

  test('bỏ qua -> nhịp sau mời người kế; hết giờ -> expired; quá 15 phút -> huỷ đơn; tắt nhận đơn -> đơn đi tiếp', async () => {
    const a = await h.readyWorker(ADMIN, { name: 'Thợ A', at: off(0.3, 0.3) });
    const b = await h.readyWorker(ADMIN, { name: 'Thợ B', at: off(0.6, 0.3) });
    const c = await h.readyWorker(ADMIN, { name: 'Thợ C', at: off(2.5, 0.3) });
    const cus = await h.customer('Khách', off(0.3, 0.3));
    const oid = await h.order(cus, C.SVC);
    const oa = await h.offer(a);
    assert.ok(oa);
    assert.equal(await h.offer(b), null); // mỗi lần chỉ mời 1 thợ (điểm cao nhất)

    await api('POST', `/api/worker/offers/${oa.id}/reject`, { token: a.token });
    await h.tick();
    const ob = await h.offer(b);
    assert.ok(ob && ob.order_id === oid);
    // A đã bỏ qua nên không còn là ứng viên: B đứng hạng 1 trong danh sách lúc mời
    assert.equal((await sql('SELECT rank_position FROM order_offers WHERE id = $1', [ob.id]))[0].rank_position, 1);
    await api('POST', `/api/worker/offers/${ob.id}/reject`, { token: b.token });
    await h.tick();
    const oc = await h.offer(c);
    assert.ok(oc && oc.order_id === oid);
    assert.equal(await h.offer(a), null); // không mời lại thợ đã bỏ qua
    assert.equal((await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body.searching.offers_sent, 3);
    // tỷ lệ nhận đơn của A sau 1 lần bỏ qua (có làm mượt): (0 + 3) / (0 + 1 + 3) = 0,75
    assert.equal((await api('GET', `/api/admin/workers/${a.id}`, { cookie: ADMIN })).body.worker.acceptance_rate, 0.75);

    // C không trả lời -> hết hạn -> không còn ai -> đơn chờ; quá 15 phút thì hệ thống huỷ
    await sql("UPDATE order_offers SET expires_at = NOW() - interval '1 second' WHERE id = $1", [oc.id]);
    await h.tick();
    assert.equal((await sql('SELECT status FROM order_offers WHERE id = $1', [oc.id]))[0].status, 'expired');
    assert.equal((await sql('SELECT status FROM orders WHERE id = $1', [oid]))[0].status, 'matching');
    await sql("UPDATE order_status_history SET created_at = NOW() - interval '16 minutes' WHERE order_id = $1", [oid]);
    await h.tick();
    assert.equal((await sql('SELECT status FROM orders WHERE id = $1', [oid]))[0].status, 'cancelled');
    assert.equal((await lastNotification(cus.id)).title, 'Chưa tìm được thợ');

    // thợ tắt nhận đơn -> lời mời đang giữ bị đóng (không tính là bỏ lỡ), đơn đi tiếp tới thợ khác
    const oid2 = await h.order(cus, C.SVC);
    const oa2 = await h.offer(a);
    assert.equal(oa2.order_id, oid2);
    await api('PATCH', '/api/worker/availability', { token: a.token, body: { online: false } });
    assert.equal((await sql('SELECT status FROM order_offers WHERE id = $1', [oa2.id]))[0].status, 'closed');
    await h.tick();
    assert.ok([(await h.offer(b))?.order_id, (await h.offer(c))?.order_id].includes(oid2));
    assert.equal((await api('GET', `/api/admin/workers/${a.id}`, { cookie: ADMIN })).body.worker.acceptance_rate, 0.75);
  });

  test('thợ huỷ khi chưa tới: đơn quay lại hàng đợi cho thợ khác; huỷ khi đã tới: đơn huỷ luôn; tỷ lệ huỷ của thợ', async () => {
    const w1 = await h.readyWorker(ADMIN, { name: 'Thợ Huỷ', at: off(-0.4, -0.4) });
    const w2 = await h.readyWorker(ADMIN, { name: 'Thợ Thay', at: off(-0.8, -0.4) });
    const cus = await h.customer('Khách', off(-0.4, -0.4));
    assert.equal((await myMe(w1)).profile.cancel_rate, null); // chưa nhận đơn nào: app hiện "—"
    const oid = await h.order(cus, C.SVC);
    const a = await h.offer(w1);
    assert.equal(await h.offer(w2), null);
    await api('POST', `/api/worker/offers/${a.id}/accept`, { token: w1.token });
    assert.equal((await myMe(w1)).profile.cancel_rate, 0);
    await advance(w1, oid, 'on_the_way');
    const r = await api('POST', `/api/worker/orders/${oid}/cancel`, { token: w1.token, body: { reason: 'Xe bị hỏng giữa đường' } });
    status(r, 200);
    assert.equal((await myMe(w1)).profile.cancel_rate, 1); // nhận 1 đơn, tự huỷ 1 đơn (số thật, không làm mượt)
    assert.equal(r.body.status, 'matching');
    assert.equal((await api('GET', '/api/worker/home', { token: w1.token })).body.availability, 'online');
    await h.tick();
    const b = await h.offer(w2);
    assert.ok(b && b.order_id === oid);
    assert.equal(await h.offer(w1), null);
    const c = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.deepEqual(c.history.map((x) => x.to_status), ['pending', 'matching', 'accepted', 'on_the_way', 'matching']);
    status(await api('GET', `/api/worker/orders/${oid}`, { token: w1.token }), 404); // không còn là đơn của thợ 1
    // tab "Đã huỷ" của thợ 1 vẫn thấy lần huỷ đó (đã chuyển thợ khác, không mở chi tiết được)
    const l1 = await myJobs(w1, 'cancelled');
    assert.deepEqual([l1.total, l1.items[0].handed_over, l1.items[0].cancel_reason], [1, true, 'Xe bị hỏng giữa đường']);

    await api('POST', `/api/worker/offers/${b.id}/accept`, { token: w2.token });
    await advance(w2, oid, 'on_the_way');
    await advance(w2, oid, 'arrived');
    const r2 = await api('POST', `/api/worker/orders/${oid}/cancel`, { token: w2.token, body: { reason: 'Khách không có mặt' } });
    assert.equal(r2.body.status, 'cancelled');
    assert.equal((await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body.cancel_reason, 'Khách không có mặt');
    status(await advance(w2, oid, 'in_progress'), 400); // đơn đã huỷ: không đi tiếp được
    const l2 = await myJobs(w2, 'cancelled');
    assert.deepEqual([l2.total, l2.items[0].status, l2.items[0].cancel_reason], [1, 'cancelled', 'Khách không có mặt']);
    assert.equal((await api('GET', '/api/worker/home', { token: w2.token })).body.availability, 'online');
  });

  test('mỗi nhịp xét đơn theo thứ tự đặt: đơn đặt trước được mời thợ điểm cao nhất, đơn sau lấy thợ còn lại', async () => {
    const w1 = await h.readyWorker(ADMIN, { name: 'Thợ Lô 1', at: off(5, 5) });
    const w2 = await h.readyWorker(ADMIN, { name: 'Thợ Lô 2', at: off(5, 7) });
    const cA = await h.customer('Khách A', off(5, 6.2));
    const cB = await h.customer('Khách B', off(5, 9.5));
    // Đơn A (đặt trước) gần thợ 2 hơn nên được mời thợ 2; đơn B xét sau, thợ 2 đã có lời mời nên B được mời thợ 1.
    const oa = await h.order(cA, C.SVC, { tick: false });
    const ob = await h.order(cB, C.SVC, { tick: false });
    assert.equal(await h.offer(w1), null); // chưa tới nhịp điều phối
    const res = await h.tick();
    assert.deepEqual([res.orders, res.assigned], [2, 2]);
    assert.equal((await h.offer(w2)).order_id, oa);
    assert.equal((await h.offer(w1)).order_id, ob);
    // thợ 1 bỏ qua -> nhịp sau đơn B không còn ai (thợ 2 đang giữ lời mời của đơn A)
    await api('POST', `/api/worker/offers/${(await h.offer(w1)).id}/reject`, { token: w1.token });
    assert.equal((await h.tick()).assigned, 0);
  });
});

// ═════════════════════════════════════════════════════════════════════════
describe('Realtime (Socket.IO) + admin', () => {
  beforeEach(() => reset());

  test('thợ nhận offer:new tức thì, khách nhận worker:location khi thợ di chuyển', async () => {
    const w = await h.readyWorker(ADMIN, { at: off(0.4, 0) });
    const cus = await h.customer();
    const ws = await socket(w.token);
    const cs = await socket(cus.token);
    try {
      const gotOffer = new Promise((r) => ws.once('offer:new', r));
      const oid = await h.order(cus, C.SVC);
      const ev = await gotOffer;
      assert.equal(ev.order_id, oid);
      const gotUpdate = new Promise((r) => cs.once('order:updated', r));
      await api('POST', `/api/worker/offers/${ev.offer_id}/accept`, { token: w.token });
      assert.equal((await gotUpdate).status, 'accepted');
      await advance(w, oid, 'on_the_way');
      const gotLoc = new Promise((r) => cs.once('worker:location', r));
      await api('PATCH', '/api/worker/location', { token: w.token, body: { latitude: 21.03, longitude: 105.85 } });
      const loc = await gotLoc;
      assert.deepEqual([loc.order_id, loc.lat], [oid, 21.03]);
    } finally {
      ws.close();
      cs.close();
    }
  });

  test('khách huỷ khi đang tìm thợ -> app thợ gỡ lời mời ngay; admin huỷ đơn đã nhận -> thợ được báo, hết bận', async () => {
    const w = await h.readyWorker(ADMIN, { at: off(0.4, 0) });
    const cus = await h.customer();
    const ws = await socket(w.token);
    try {
      const oid = await h.order(cus, C.SVC);
      const live = await h.offer(w);
      assert.equal(live.order_id, oid);
      const closed = new Promise((r) => ws.once('offer:closed', r));
      status(await api('POST', `/api/customer/orders/${oid}/cancel`, { token: cus.token, body: { reason: 'Đặt nhầm' } }), 200);
      assert.equal((await closed).offer_id, live.id);
      assert.equal(await h.offer(w), null);
      // lời mời bị đóng vì khách huỷ không bị tính là thợ bỏ lỡ
      assert.equal((await sql('SELECT status FROM order_offers WHERE id = $1', [live.id]))[0].status, 'closed');

      const oid2 = await h.order(cus, C.SVC);
      status(await api('POST', `/api/worker/offers/${(await h.offer(w)).id}/accept`, { token: w.token }), 200);
      await advance(w, oid2, 'on_the_way');
      assert.equal((await api('GET', '/api/worker/home', { token: w.token })).body.availability, 'busy');
      const updated = new Promise((r) => ws.once('order:updated', r));
      status(await api('POST', `/api/admin/orders/${oid2}/cancel`, { cookie: ADMIN, body: { reason: 'Khách báo không cần nữa' } }), 200);
      assert.equal((await updated).status, 'cancelled');
      assert.equal((await api('GET', '/api/worker/home', { token: w.token })).body.availability, 'online');
      const note = await lastNotification(w.id);
      assert.deepEqual([note.title, note.data.order_id], ['Đơn đã bị huỷ', oid2]);
      const c = (await myJobs(w)).items.find((x) => x.id === oid2);
      assert.deepEqual([c.status, c.cancel_reason], ['cancelled', 'Khách báo không cần nữa']);
    } finally {
      ws.close();
    }
  });

  test('admin bỏ duyệt thợ đang nhận đơn: thợ bị tắt nhận đơn, lời mời bị thu hồi, app được báo', async () => {
    const w = await h.readyWorker(ADMIN, { name: 'Thợ Bị Bỏ Duyệt', at: off(0.4, 0) });
    const cus = await h.customer();
    const ws = await socket(w.token);
    try {
      const oid = await h.order(cus, C.SVC);
      const live = await h.offer(w);
      assert.equal(live.order_id, oid);
      const closed = new Promise((r) => ws.once('offer:closed', r));
      const noti = new Promise((r) => ws.once('notification:new', r));
      status(await api('PATCH', `/api/admin/workers/${w.id}/verification`, { cookie: ADMIN, body: { status: 'rejected', note: 'Ảnh chân dung không rõ mặt' } }), 200);
      assert.equal((await closed).offer_id, live.id);
      assert.equal((await noti).type, 'verification');
      const home = (await api('GET', '/api/worker/home', { token: w.token })).body;
      assert.deepEqual([home.availability, home.review_state, home.can_go_online], ['offline', 'rejected', false]);
      assert.match(home.blockers[0], /Ảnh chân dung không rõ mặt/);
    } finally {
      ws.close();
    }
  });
});
