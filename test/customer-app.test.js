/**
 * Kiểm thử tích hợp phần App Khách hàng cùng App Thợ:
 * tài khoản (email / SĐT, quên & đổi mật khẩu), quy tắc đặt đơn (ảnh tình trạng, bắt buộc SĐT),
 * chi tiết đơn cho khách (đang tìm thợ, ảnh trước/sau), chat có ảnh và thanh toán (không tiền mặt).
 *   npm test
 */
import './env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as h from './helpers.js';

const { api, sql, off } = h;
let C;
let ADMIN;

before(async () => {
  await h.start();
});
after(async () => {
  await h.stop();
});

const status = (r, code) => assert.equal(r.status, code, JSON.stringify(r.body));
const advance = (w, id, st, extra = {}) => api('POST', `/api/worker/orders/${id}/status`, { token: w.token, body: { status: st, ...extra } });

describe('App khách: tài khoản', () => {
  test('đăng ký bằng email, đăng nhập bằng email hoặc SĐT, chặn tài khoản thợ, đổi mật khẩu, quên mật khẩu', async () => {
    C = await h.reset();
    const email = `khach.${Date.now()}@test.vn`;
    const phone = h.phone();

    status(await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách A', email, password: '123' } }), 400);
    status(await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách A', email, password: '12345678' } }), 400); // quá phổ biến
    status(await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách A', email, password: 'chikhongso' } }), 400); // thiếu số
    status(await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách A', password: 'Khach2026' } }), 400);
    const reg = await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách A', email, phone, password: 'Khach2026' } });
    status(reg, 201);
    assert.equal(reg.body.user.role, 'customer');
    status(await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách B', email: email.toUpperCase(), password: 'Khach2026' } }), 409);

    status(await api('POST', '/api/customer/auth/login', { body: { identifier: email, password: 'Khach2026' } }), 200);
    status(await api('POST', '/api/customer/auth/login', { body: { identifier: phone, password: 'Khach2026' } }), 200);
    const wrong = await api('POST', '/api/customer/auth/login', { body: { identifier: email, password: 'sai-mat-khau' } });
    status(wrong, 401);
    assert.match(wrong.body.message, /Sai email/);

    // Tài khoản thợ không đăng nhập được app khách
    const w = await h.registerWorker('Thợ Thử');
    const asWorker = await api('POST', '/api/customer/auth/login', { body: { identifier: w.email, password: h.WORKER_PW } });
    status(asWorker, 403);
    assert.match(asWorker.body.message, /tài khoản thợ/);

    const token = reg.body.token;
    const me = await api('GET', '/api/customer/auth/me', { token });
    assert.equal(me.body.user.id, reg.body.user.id);
    status(await api('POST', '/api/customer/auth/change-password', { token, body: { old_password: 'sai', new_password: 'matkhaumoi1' } }), 400);
    status(await api('POST', '/api/customer/auth/change-password', { token, body: { old_password: 'Khach2026', new_password: 'matkhaumoi1' } }), 200);
    status(await api('POST', '/api/customer/auth/login', { body: { identifier: email, password: 'matkhaumoi1' } }), 200);

    // Quên mật khẩu: môi trường test không có SMTP nên mã trả về debug_code
    const fp = await api('POST', '/api/customer/auth/forgot-password', { body: { email } });
    status(fp, 200);
    assert.match(fp.body.debug_code, /^\d{6}$/);
    status(await api('POST', '/api/customer/auth/reset-password', { body: { email, code: '000000', new_password: 'khac12345' } }), 400);
    status(await api('POST', '/api/customer/auth/reset-password', { body: { email, code: fp.body.debug_code, new_password: 'khac12345' } }), 200);
    status(await api('POST', '/api/customer/auth/login', { body: { identifier: email, password: 'khac12345' } }), 200);
    // Email của thợ: không tạo mã qua app khách
    const fpWorker = await api('POST', '/api/customer/auth/forgot-password', { body: { email: w.email } });
    assert.equal(fpWorker.body.debug_code, undefined);
  });

  test('cập nhật hồ sơ: SĐT không trùng, không xoá được cả email lẫn SĐT', async () => {
    const a = await h.customer('Khách Một');
    const b = await h.customer('Khách Hai');
    const phoneB = (await sql('SELECT phone FROM users WHERE id = $1', [b.id]))[0].phone;
    status(await api('PATCH', '/api/customer/profile', { token: a.token, body: { phone: phoneB } }), 409);
    status(await api('PATCH', '/api/customer/profile', { token: a.token, body: { phone: '123' } }), 400);
    status(await api('PATCH', '/api/customer/profile', { token: a.token, body: { phone: null } }), 400);
    const ok = await api('PATCH', '/api/customer/profile', { token: a.token, body: { email: `mot.${Date.now()}@test.vn`, full_name: 'Khách Một Mới' } });
    status(ok, 200);
    assert.equal(ok.body.user.full_name, 'Khách Một Mới');
  });
});

describe('App khách: đặt đơn khớp với bộ điều phối và app thợ', () => {
  test('quy tắc đặt đơn: cần SĐT, tối đa 6 ảnh tình trạng; thợ thấy ảnh, khách thấy tiến độ và ảnh trước/sau', async () => {
    C = await h.reset();
    ADMIN = await h.adminCookie();

    // Khách đăng ký bằng email, chưa có SĐT -> chưa đặt được
    const reg = await api('POST', '/api/customer/auth/register', { body: { full_name: 'Khách Email', email: `e.${Date.now()}@test.vn`, password: 'Khach2026' } });
    const t = reg.body.token;
    const [lat, lng] = off();
    const addr = await api('POST', '/api/customer/addresses', { token: t, body: { address_text: '1 Tràng Tiền', lat, lng } });
    const noPhone = await api('POST', '/api/customer/orders', { token: t, body: { service_id: C.SVC, address_id: addr.body.id } });
    status(noPhone, 400);
    assert.match(noPhone.body.message, /số điện thoại/);
    status(await api('PATCH', '/api/customer/profile', { token: t, body: { phone: h.phone() } }), 200);

    status(
      await api('POST', '/api/customer/orders', {
        token: t,
        body: { service_id: C.SVC, address_id: addr.body.id, image_urls: Array(7).fill('http://x.vn/media/a.jpg') },
      }),
      400,
    );

    const img = await h.upload(t); // khách tải ảnh qua đúng API dùng chung
    const w = await h.readyWorker(ADMIN, { name: 'Thợ Nhận', at: off(0.5, 0.5) });
    const created = await api('POST', '/api/customer/orders', {
      token: t,
      body: { service_id: C.SVC, address_id: addr.body.id, description: 'Ổ cắm cháy đen', image_urls: [img] },
    });
    status(created, 201);
    const oid = created.body.id;
    assert.deepEqual(created.body.image_urls, [img]);
    assert.ok(created.body.searching.deadline_at); // đang tìm thợ, có giờ tự huỷ nếu chưa ai nhận
    assert.equal(created.body.photos.length, 0);
    await h.tick(); // nhịp điều phối kế tiếp (<= 2 giây ngoài đời) gửi lời mời

    // Thợ thấy ảnh tình trạng trong lời mời / chi tiết đơn
    const off1 = await h.offer(w);
    assert.equal(off1.order_id, oid);
    status(await api('POST', `/api/worker/offers/${off1.id}/accept`, { token: w.token }), 200);
    const job = (await api('GET', `/api/worker/orders/${oid}`, { token: w.token })).body;
    assert.deepEqual(job.image_urls, [img]);

    // Xem đơn chỉ đọc: không tạo thêm lời mời
    const before = (await sql('SELECT COUNT(*)::int AS n FROM order_offers WHERE order_id = $1', [oid]))[0].n;
    let d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    assert.equal((await sql('SELECT COUNT(*)::int AS n FROM order_offers WHERE order_id = $1', [oid]))[0].n, before);
    assert.equal(d.status, 'accepted');
    assert.equal(d.searching, null);

    // Thợ làm đơn: ảnh trước/sau -> khách thấy
    status(await advance(w, oid, 'on_the_way'), 200);
    status(await advance(w, oid, 'arrived'), 200);
    // Báo giá phát sinh (lúc đã đến, trước khi sửa); khách từ chối -> thợ làm theo giá cơ bản
    const q = await api('POST', `/api/worker/orders/${oid}/extra-quotes`, { token: w.token, body: { description: 'Thay dây', amount: 50000 } });
    status(q, 201);
    const qid = q.body.extra_quotes.find((x) => x.status === 'pending').id; // API thợ trả lại chi tiết đơn
    status(await api('POST', `/api/customer/orders/${oid}/quotes/${qid}/reject`, { token: t }), 200);
    d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    assert.equal(d.extra_quotes[0].status, 'rejected');
    status(await api('POST', `/api/customer/orders/${oid}/quotes/${qid}/approve`, { token: t }), 404);

    status(await advance(w, oid, 'in_progress', { safety_confirmed: true }), 200);
    status(await api('POST', `/api/worker/orders/${oid}/photos`, { token: w.token, body: { kind: 'before', urls: [await h.upload(w.token)] } }), 201);
    status(await api('POST', `/api/worker/orders/${oid}/photos`, { token: w.token, body: { kind: 'after', urls: [await h.upload(w.token)] } }), 201);
    d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    assert.deepEqual(d.photos.map((p) => p.kind), ['before', 'after']);

    // Chat có ảnh: khách gửi ảnh, thợ nhận đúng image_url
    const chatImg = await h.upload(t);
    status(await api('POST', `/api/customer/orders/${oid}/messages`, { token: t, body: {} }), 400);
    const m = await api('POST', `/api/customer/orders/${oid}/messages`, { token: t, body: { image_url: chatImg } });
    status(m, 201);
    assert.equal(m.body.content, null);
    const wm = (await api('GET', `/api/worker/orders/${oid}/messages`, { token: w.token })).body;
    assert.equal(wm.at(-1).image_url, chatImg);

    const pub = (await api('GET', `/api/customer/workers/${w.id}`, { token: t })).body;
    assert.equal(pub.rating_count, 0);

    // Xong việc: không nhận tiền mặt, còn đơn chưa trả thì chưa đặt đơn mới
    status(await advance(w, oid, 'completed'), 200);
    d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    assert.equal(d.can_pay, true);
    status(await api('POST', `/api/customer/orders/${oid}/payments`, { token: t, body: { method: 'cash' } }), 400);
    const blocked = await api('POST', '/api/customer/orders', { token: t, body: { service_id: C.SVC, address_id: addr.body.id } });
    status(blocked, 400);
    assert.match(blocked.body.message, new RegExp(`chưa thanh toán đơn ${created.body.code}`));
    const pay = await api('POST', `/api/customer/orders/${oid}/payments`, { token: t, body: { method: 'momo' } });
    status(pay, 201);
    status(await api('POST', `/api/customer/payments/${pay.body.id}/sandbox-confirm`, { token: t }), 200);
    d = (await api('GET', `/api/customer/orders/${oid}`, { token: t })).body;
    assert.equal(d.can_pay, false);
    status(await api('POST', '/api/customer/orders', { token: t, body: { service_id: C.SVC, address_id: addr.body.id } }), 201);
  });

  test('thợ huỷ trước khi tới thì đơn quay lại tìm thợ, khách huỷ được', async () => {
    C = await h.reset();
    ADMIN = await h.adminCookie();
    const cus = await h.customer('Khách');
    const w = await h.readyWorker(ADMIN, { name: 'Thợ Huỷ', at: off(0.3, 0.3) });
    const now = await api('POST', '/api/customer/orders', { token: cus.token, body: { service_id: C.SVC, address_id: cus.addressId } });
    const oid = now.body.id;
    await h.tick();
    const o = await h.offer(w);
    assert.equal(o.order_id, oid);
    status(await api('POST', `/api/worker/offers/${o.id}/accept`, { token: w.token }), 200);
    status(await api('POST', `/api/worker/orders/${oid}/cancel`, { token: w.token, body: { reason: 'Xe hỏng' } }), 200);
    const d = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.equal(d.status, 'matching');
    assert.equal(d.worker, null);
    assert.ok(d.searching);
        assert.equal(d.can_cancel, true);
  });
});

describe('App khách: các lỗi đã sửa', () => {
  test('admin khoá / mở khoá tài khoản khách: khoá thì token cũ và đăng nhập đều bị chặn', async () => {
    C = await h.reset();
    ADMIN = await h.adminCookie();
    const cus = await h.customer('Khách Bị Khoá');
    const phoneOf = (await sql('SELECT phone FROM users WHERE id = $1', [cus.id]))[0].phone;
    status(await api('PATCH', `/api/admin/users/${cus.id}/status`, { cookie: ADMIN, body: { status: 'locked' } }), 200);
    status(await api('GET', '/api/customer/auth/me', { token: cus.token }), 401);
    status(await api('POST', '/api/customer/auth/login', { body: { identifier: phoneOf, password: '12345678' } }), 403);
    status(await api('PATCH', `/api/admin/users/${cus.id}/status`, { cookie: ADMIN, body: { status: 'active' } }), 200);
    status(await api('GET', '/api/customer/auth/me', { token: cus.token }), 200);
  });

  test('khách thấy safety_checked_at; huỷ đơn đã huỷ báo đúng lý do', async () => {
    C = await h.reset();
    const cus = await h.customer('Khách An Toàn');
    const created = await api('POST', '/api/customer/orders', { token: cus.token, body: { service_id: C.SVC, address_id: cus.addressId } });
    status(created, 201);
    const oid = created.body.id;
    assert.ok('safety_checked_at' in created.body);
    assert.equal(created.body.safety_checked_at, null);
    await sql('UPDATE orders SET safety_checked_at = NOW() WHERE id = $1', [oid]);
    const d = (await api('GET', `/api/customer/orders/${oid}`, { token: cus.token })).body;
    assert.ok(d.safety_checked_at);
    const list = (await api('GET', '/api/customer/orders?group=active', { token: cus.token })).body;
    assert.ok(list.items[0].safety_checked_at);

    status(await api('POST', `/api/customer/orders/${oid}/cancel`, { token: cus.token, body: { reason: 'Đổi ý' } }), 200);
    const again = await api('POST', `/api/customer/orders/${oid}/cancel`, { token: cus.token, body: { reason: 'Đổi ý' } });
    status(again, 400);
    assert.match(again.body.message, /đã được huỷ trước đó/);
  });

  test('ID quá lớn trả 400 thay vì lỗi 500 (app khách và app thợ)', async () => {
    C = await h.reset();
    const cus = await h.customer('Khách ID');
    const w = await h.registerWorker('Thợ ID');
    const big = '99999999999999999999';
    status(await api('GET', `/api/customer/orders/${big}`, { token: cus.token }), 400);
    status(await api('GET', `/api/customer/orders/${big}/messages`, { token: cus.token }), 400);
    status(await api('GET', `/api/customer/workers/${big}`, { token: cus.token }), 400);
    status(await api('PATCH', `/api/customer/addresses/${big}`, { token: cus.token, body: { label: 'x' } }), 400);
    status(await api('GET', `/api/worker/orders/${big}`, { token: w.token }), 400);
  });
});