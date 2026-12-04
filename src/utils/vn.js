/** Tiện ích hiển thị tiền / tên theo kiểu Việt Nam (dùng trong nội dung thông báo) */

/** 370000 -> "370.000đ" */
export const money = (n) => `${Math.round(Number(n) || 0).toLocaleString('vi-VN')}đ`;

/** Tên gọi ngắn hiện cho thợ trước khi nhận đơn (không lộ họ tên đầy đủ): "Nguyễn Văn An" -> "An" */
export const givenName = (fullName) => (fullName ? fullName.trim().split(/\s+/).pop() : 'Khách hàng');
