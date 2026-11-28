-- Up Migration
-- =====================================================================
-- CSDL THỢ NHANH (PostgreSQL 16 + PostGIS). Gộp toàn bộ migration cũ thành 1 file, rút gọn ngày 17/11/2026.
-- Thay đổi CSDL từ nay: tạo migration MỚI (npm run migrate:create -- ten-thay-doi), không sửa file này.
--
-- Các nhóm bảng:
--   1. Tài khoản      users, customer_addresses, device_tokens, password_reset_codes
--   2. Dịch vụ        service_categories, services
--   3. Thợ            workers, worker_skills, worker_documents
--   4. Đơn            orders, order_status_history, order_photos, order_extra_quotes, messages, reviews, complaints
--   5. Ghép cặp       order_offers (thông số thuật toán cố định trong code: src/algorithms/scoring.js)
--   6. Tiền           payments, worker_transactions, worker_withdrawals
--   7. Thông báo      notifications
-- Quy ước: tiền là số nguyên VND (NUMERIC(_, 0)); thời gian TIMESTAMPTZ; toạ độ GEOGRAPHY(POINT, 4326).
-- =====================================================================
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TYPE user_role AS ENUM ('admin', 'worker', 'customer');
CREATE TYPE user_status AS ENUM ('active', 'locked', 'deleted');
CREATE TYPE verification_status AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE document_type AS ENUM ('id_card_front', 'id_card_back', 'portrait', 'certificate');
CREATE TYPE order_status AS ENUM ('pending', 'matching', 'accepted', 'on_the_way', 'arrived', 'in_progress', 'completed', 'cancelled');
-- offered: đang chờ thợ trả lời · accepted: thợ nhận · rejected: thợ bỏ qua · expired: hết giờ thợ không trả lời
-- closed: hệ thống đóng (đơn đã có thợ khác / bị huỷ / thợ tắt nhận đơn) · cancelled: thợ đã nhận rồi huỷ
CREATE TYPE offer_status AS ENUM ('offered', 'accepted', 'rejected', 'expired', 'closed', 'cancelled');
CREATE TYPE quote_status AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
CREATE TYPE payment_method AS ENUM ('momo', 'vnpay');   -- không nhận tiền mặt
CREATE TYPE payment_status AS ENUM ('pending', 'success', 'failed', 'refunded');
-- earning: thực nhận của 1 đơn (đã trừ phí) · withdraw: rút tiền · refund: hoàn lệnh rút bị từ chối
CREATE TYPE wallet_txn_type AS ENUM ('earning', 'withdraw', 'refund');
CREATE TYPE complaint_type AS ENUM ('complaint', 'warranty');
CREATE TYPE complaint_status AS ENUM ('open', 'processing', 'resolved', 'rejected');
CREATE TYPE device_platform AS ENUM ('android', 'ios', 'web');

-- ─────────────────────────────────────────────────────────────────────
-- 1. Tài khoản
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    phone VARCHAR(15) UNIQUE,
    email VARCHAR(255) UNIQUE,
    password_hash VARCHAR(255),                 -- NULL: tài khoản chỉ đăng nhập Google / Facebook (app khách)
    full_name VARCHAR(100) NOT NULL,
    avatar_url TEXT,
    role user_role NOT NULL,
    status user_status NOT NULL DEFAULT 'active',
    google_id VARCHAR(100) UNIQUE,
    facebook_id VARCHAR(100) UNIQUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (phone IS NOT NULL OR email IS NOT NULL)
);

CREATE TABLE customer_addresses (
    id BIGSERIAL PRIMARY KEY,
    customer_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label VARCHAR(50),
    address_text TEXT NOT NULL,
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Thiết bị nhận thông báo đẩy (app khách)
CREATE TABLE device_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    platform device_platform NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Mã đặt lại mật khẩu qua email (app khách); chỉ lưu bản băm
CREATE TABLE password_reset_codes (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash VARCHAR(255) NOT NULL,
    attempts SMALLINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────────────
-- 2. Dịch vụ (chỉ nghề điện: 4 nhóm)
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE service_categories (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    icon_url TEXT,
    description TEXT,
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE services (
    id SERIAL PRIMARY KEY,
    category_id INT NOT NULL REFERENCES service_categories(id),
    name VARCHAR(150) NOT NULL,
    description TEXT,
    base_price NUMERIC(12, 0) NOT NULL CHECK (base_price >= 0),   -- giá công cơ bản, khách biết trước khi đặt
    unit VARCHAR(30) NOT NULL DEFAULT 'lần',
    warranty_days INT NOT NULL DEFAULT 0 CHECK (warranty_days >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (category_id, name)
);

-- ─────────────────────────────────────────────────────────────────────
-- 3. Thợ
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE workers (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    bio TEXT,
    experience_years SMALLINT NOT NULL DEFAULT 0 CHECK (experience_years >= 0),  -- thợ tự khai, chỉ để tham khảo (tiêu chí Kinh nghiệm đếm đơn đã làm)
    -- Duyệt hồ sơ
    verification_status verification_status NOT NULL DEFAULT 'pending',
    verification_note TEXT,                     -- lý do từ chối chung
    submitted_at TIMESTAMPTZ,                   -- lúc thợ bấm "Gửi hồ sơ" (NULL = đang điền dở)
    verified_at TIMESTAMPTZ,
    verified_by BIGINT REFERENCES users(id),
    -- Trạng thái nhận đơn + vị trí (app gửi khi đang nhận đơn / đang làm đơn; máy chủ chỉ giữ vị trí mới nhất).
    -- "Đang bận" không lưu: thợ bận = đang có đơn chưa xong (tính khi cần)
    is_online BOOLEAN NOT NULL DEFAULT FALSE,   -- thợ bật "Nhận đơn"
    current_location GEOGRAPHY(POINT, 4326),
    location_updated_at TIMESTAMPTZ,
    -- Số liệu dùng cho ghép cặp (tỷ lệ nhận đơn, số đơn hôm nay tính từ order_offers / orders lúc ghép)
    rating_avg NUMERIC(3, 2) NOT NULL DEFAULT 0,          -- số sao trung bình, dùng trong điểm Tin cậy (làm mượt khi chấm)
    rating_count INT NOT NULL DEFAULT 0,
    total_jobs INT NOT NULL DEFAULT 0,                    -- số đơn đã hoàn thành
    wallet_balance NUMERIC(14, 0) NOT NULL DEFAULT 0 CHECK (wallet_balance >= 0),
    -- Tài khoản ngân hàng nhận tiền rút (mỗi thợ 1 tài khoản; để trống = chưa liên kết)
    bank_name VARCHAR(100),
    bank_account_number VARCHAR(30),
    bank_account_holder VARCHAR(150),
    bank_updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Nhóm dịch vụ thợ nhận làm (chỉ được mời đơn thuộc các nhóm này)
CREATE TABLE worker_skills (
    worker_id BIGINT NOT NULL REFERENCES workers(user_id) ON DELETE CASCADE,
    category_id INT NOT NULL REFERENCES service_categories(id),
    PRIMARY KEY (worker_id, category_id)
);

-- Giấy tờ xác minh: 3 ảnh bắt buộc (CCCD 2 mặt, chân dung) + chứng chỉ (không bắt buộc, tối đa 5).
-- Thợ đã duyệt gửi ảnh mới cho 1 loại bắt buộc: ảnh cũ vẫn hiệu lực tới khi admin duyệt ảnh mới (ảnh cũ bị xoá)
CREATE TABLE worker_documents (
    id BIGSERIAL PRIMARY KEY,
    worker_id BIGINT NOT NULL REFERENCES workers(user_id) ON DELETE CASCADE,
    doc_type document_type NOT NULL,
    file_url TEXT NOT NULL,
    status verification_status NOT NULL DEFAULT 'pending',
    reviewed_by BIGINT REFERENCES users(id),
    reviewed_at TIMESTAMPTZ,
    reject_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_worker_documents_worker ON worker_documents(worker_id);

-- ─────────────────────────────────────────────────────────────────────
-- 4. Đơn
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE orders (
    id BIGSERIAL PRIMARY KEY,
    code VARCHAR(20) NOT NULL UNIQUE,
    customer_id BIGINT NOT NULL REFERENCES users(id),
    worker_id BIGINT REFERENCES workers(user_id),          -- NULL khi đang tìm thợ
    service_id INT NOT NULL REFERENCES services(id),
    address_text TEXT NOT NULL,                             -- chép từ sổ địa chỉ của khách lúc đặt
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    description TEXT,
    image_urls TEXT[] NOT NULL DEFAULT '{}',                -- ảnh tình trạng khách gửi khi đặt
    status order_status NOT NULL DEFAULT 'pending',
    -- Tiền: khách trả = estimated_price + extra_amount; thợ nhận = khách trả - commission_amount
    estimated_price NUMERIC(12, 0) NOT NULL,                -- giá công cơ bản
    extra_amount NUMERIC(12, 0) NOT NULL DEFAULT 0,         -- báo giá phát sinh khách đã đồng ý
    final_price NUMERIC(12, 0),
    commission_amount NUMERIC(12, 0),
    accepted_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    cancelled_by BIGINT REFERENCES users(id),
    cancel_reason TEXT,
    warranty_until TIMESTAMPTZ,
    safety_checked_at TIMESTAMPTZ,                          -- thợ xác nhận kiểm tra an toàn điện lúc bắt đầu sửa
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_status_history (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    from_status order_status,
    to_status order_status NOT NULL,
    changed_by BIGINT REFERENCES users(id),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ảnh trước / sau khi sửa (ảnh sau bắt buộc trước khi hoàn thành)
CREATE TABLE order_photos (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    uploader_id BIGINT NOT NULL REFERENCES users(id),
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('before', 'after')),
    url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Báo giá phát sinh: thợ gửi lúc đã đến, trước khi sửa; khách đồng ý thì cộng vào orders.extra_amount
CREATE TABLE order_extra_quotes (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    worker_id BIGINT NOT NULL REFERENCES workers(user_id),
    description TEXT NOT NULL,
    amount NUMERIC(12, 0) NOT NULL CHECK (amount > 0),
    status quote_status NOT NULL DEFAULT 'pending',
    responded_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    sender_id BIGINT NOT NULL REFERENCES users(id),
    content TEXT,
    image_url TEXT,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (content IS NOT NULL OR image_url IS NOT NULL)
);

-- Mỗi đơn hoàn thành được khách đánh giá 1 lần; cập nhật workers.rating_avg / rating_count
CREATE TABLE reviews (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL UNIQUE REFERENCES orders(id),
    customer_id BIGINT NOT NULL REFERENCES users(id),
    worker_id BIGINT NOT NULL REFERENCES workers(user_id),
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT,
    image_urls TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Khiếu nại / yêu cầu bảo hành của khách
CREATE TABLE complaints (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id),
    customer_id BIGINT NOT NULL REFERENCES users(id),
    type complaint_type NOT NULL DEFAULT 'complaint',
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    image_urls TEXT[] NOT NULL DEFAULT '{}',
    status complaint_status NOT NULL DEFAULT 'open',
    handled_by BIGINT REFERENCES users(id),
    resolution TEXT,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────────────
-- 5. Ghép cặp
-- ─────────────────────────────────────────────────────────────────────
-- Hàng đợi tìm thợ = các đơn có status 'matching'. Mỗi nhịp 2 giây hệ thống xét các đơn này theo thứ tự đặt,
-- mời thợ điểm cao nhất còn rảnh và ghi 1 lời mời / đơn vào bảng dưới. Quá 15 phút chưa có thợ nhận thì huỷ đơn.

-- Lời mời nhận đơn gửi cho thợ (mỗi thợ được mời 1 đơn tối đa 1 lần)
CREATE TABLE order_offers (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    worker_id BIGINT NOT NULL REFERENCES workers(user_id),
    score NUMERIC(8, 5) NOT NULL,                           -- điểm phù hợp thợ – đơn lúc mời
    distance_km NUMERIC(7, 3),
    rank_position SMALLINT,                                 -- hạng của thợ trong danh sách ứng viên của đơn (1 = điểm cao nhất)
    status offer_status NOT NULL DEFAULT 'offered',
    cancel_reason TEXT,                                     -- lý do khi thợ đã nhận rồi huỷ (status = 'cancelled')
    offered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    responded_at TIMESTAMPTZ,
    UNIQUE (order_id, worker_id)
);

-- ─────────────────────────────────────────────────────────────────────
-- 6. Tiền
-- ─────────────────────────────────────────────────────────────────────
-- Khách trả qua MoMo / VNPay (sandbox); không nhận tiền mặt
CREATE TABLE payments (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES orders(id),
    method payment_method NOT NULL,
    amount NUMERIC(12, 0) NOT NULL CHECK (amount >= 0),
    status payment_status NOT NULL DEFAULT 'pending',
    provider_txn_id VARCHAR(100),
    provider_response JSONB,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Lệnh rút tiền về ngân hàng: chờ admin duyệt (pending) -> completed / rejected (hoàn tiền vào ví)
CREATE TABLE worker_withdrawals (
    id BIGSERIAL PRIMARY KEY,
    worker_id BIGINT NOT NULL REFERENCES workers(user_id) ON DELETE CASCADE,
    amount NUMERIC(14, 0) NOT NULL CHECK (amount > 0),
    bank_name VARCHAR(100) NOT NULL,
    account_number VARCHAR(30) NOT NULL,
    account_holder VARCHAR(150) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rejected')),
    transaction_code VARCHAR(100),
    note TEXT,
    processed_by BIGINT REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

-- Sổ ví thợ: mọi thay đổi workers.wallet_balance đều có 1 dòng ở đây (balance_after = số dư sau giao dịch)
CREATE TABLE worker_transactions (
    id BIGSERIAL PRIMARY KEY,
    worker_id BIGINT NOT NULL REFERENCES workers(user_id),
    order_id BIGINT REFERENCES orders(id),
    withdrawal_id BIGINT REFERENCES worker_withdrawals(id),
    type wallet_txn_type NOT NULL,
    amount NUMERIC(14, 0) NOT NULL,                         -- dương: cộng vào ví, âm: trừ
    balance_after NUMERIC(14, 0) NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────────────
-- 7. Thông báo trong app
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE notifications (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    body TEXT,
    type VARCHAR(50) NOT NULL,
    data JSONB,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─────────────────────────────────────────────────────────────────────
-- Chỉ mục
-- ─────────────────────────────────────────────────────────────────────
CREATE INDEX idx_users_role ON users(role);
CREATE INDEX idx_addresses_customer ON customer_addresses(customer_id);
CREATE INDEX idx_password_reset_user ON password_reset_codes(user_id, created_at DESC);
CREATE INDEX idx_services_category ON services(category_id);
CREATE INDEX idx_workers_location ON workers USING GIST (current_location);         -- tìm thợ quanh đơn (ST_DWithin)
CREATE INDEX idx_workers_online ON workers(is_online) WHERE verification_status = 'approved';
CREATE INDEX idx_worker_skills_category ON worker_skills(category_id);
CREATE INDEX idx_orders_customer ON orders(customer_id, created_at DESC);
CREATE INDEX idx_orders_worker ON orders(worker_id, created_at DESC);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_created ON orders(created_at);
CREATE INDEX idx_orders_location ON orders USING GIST (location);
CREATE INDEX idx_status_history_order ON order_status_history(order_id);
CREATE INDEX idx_order_photos_order ON order_photos(order_id);
CREATE INDEX idx_quotes_order ON order_extra_quotes(order_id);
CREATE INDEX idx_messages_order ON messages(order_id, created_at);
CREATE INDEX idx_reviews_worker ON reviews(worker_id, created_at DESC);
CREATE INDEX idx_complaints_status ON complaints(status, created_at DESC);
CREATE INDEX idx_offers_worker ON order_offers(worker_id, status);           -- tỷ lệ nhận đơn, lời mời đang giữ
CREATE INDEX idx_offers_live ON order_offers(status, expires_at);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_withdrawals_worker ON worker_withdrawals(worker_id, created_at DESC);
CREATE INDEX idx_worker_txn_worker ON worker_transactions(worker_id, created_at DESC);
CREATE UNIQUE INDEX uq_worker_txn_order_type ON worker_transactions(order_id, type) WHERE order_id IS NOT NULL;  -- mỗi đơn ghi ví 1 lần
CREATE INDEX idx_notifications_user ON notifications(user_id, is_read, created_at DESC);

-- Down Migration
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
