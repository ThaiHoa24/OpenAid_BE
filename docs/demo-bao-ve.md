# Trình diễn OpenAid trước hội đồng

Mở đầu bằng câu “Các chiến dịch, số lượng và biên bản trong phần này là dữ liệu mô phỏng. Ảnh chỉ dùng để minh họa quy trình.” Các chiến dịch mới có hậu tố **(Demo)** và mô tả rõ phạm vi sử dụng. Ảnh được tải từ Unsplash nên máy trình chiếu cần có Internet. Xem [nguồn từng ảnh](../prisma/defense/photos.mjs).

## Kịch bản 3 phút

1. **Khách truy cập** mở `/events`, tìm `Quảng Trị` và xem nhu cầu của **Gạo về vùng lũ Quảng Trị (Demo)**. Có thể thử đổi danh mục hoặc tìm `Nam Trà My` để minh họa lọc chiến dịch.
2. **Nhà hảo tâm** đăng nhập bằng `user@openaid.demo` và mở `/my/donations`. Chọn mã `DON-2026-DEMO05`. Đơn 10 kg gạo thuộc lô `LO-DEMO-01` gồm 120 kg. Chuyến `XE-DEMO-01` giao 40 kg tại mỗi điểm trong ba điểm. Hệ thống truy vết theo lô, nên không thể khẳng định riêng túi gạo 10 kg đã tới hộ nào.
3. **Khách truy cập** mở `/track/DON-2026-DEMO05` để xem ảnh đã duyệt và nhật ký. Đối chiếu với `/track/DON-2026-DEMO04` khi chuyến xe vẫn đang đi.
4. **Ban tổ chức** đăng nhập bằng `organizer@openaid.demo`, mở `/organizer/dashboard`, chọn **Chăn ấm cho học sinh bán trú A Lưới (Demo)** rồi chọn **Xuất CSV**. Báo cáo có 12 đơn, 2 chuyến, 6 lượt bàn giao. Toàn bộ 85 chăn và 90 áo đã được trao. Tồn kho cuối kỳ bằng 0 cho cả hai mặt hàng.
5. **Quản trị viên** đăng nhập bằng `admin@openaid.demo`, mở `/admin/events` để xem **Ngày hội vệ sinh học đường ở Hội An (Demo)** đang chờ duyệt. Có thể mở `/admin/organizations` để xem hồ sơ **Mái nhà sau bão (Demo)**.

## Mã tra cứu dự phòng

| Mã trong `/track` | Hiện vật của người dùng demo | Trạng thái ban đầu |
| --- | --- | --- |
| `DON-2026-DEMO01` | 24 chai nước | Chờ tiếp nhận tại Bến Tre |
| `DON-2026-DEMO02` | 80 quyển vở | Đã nhập kho tại Nam Trà My |
| `DON-2026-DEMO03` | 15 chăn | Lô `LO-DEMO-05` sẵn sàng điều phối |
| `DON-2026-DEMO04` | 10 áo ấm | Chuyến `XE-DEMO-02` đã tới điểm đầu, chưa bàn giao |
| `DON-2026-DEMO05` | 10 kg gạo | Đã trao, có minh họa công khai |
| `DON-2026-DEMO06` | 10 chăn | Chiến dịch A Lưới đã đóng và đối soát |

Đây là sáu đơn riêng biệt. Tài khoản `user@openaid.demo` còn là trưởng đoàn chuyến `XE-DEMO-02`, với `volunteer.b@openaid.demo` là thành viên.

## Đăng nhập bốn tổ chức mới

Xem [bảng tài khoản và mật khẩu demo trong README](../README.md#tài-khoản-demo-cho-nhóm-kiểm-thử) để đăng nhập theo từng vai trò. Bốn tài khoản Organizer dưới đây quản lý bốn tổ chức khác nhau trên Aiven.

| Tổ chức | Email đăng nhập | Trạng thái lúc cấp mật khẩu |
| --- | --- | --- |
| Bếp ấm ven sông | `defense.01@openaid.example.invalid` | Đã duyệt |
| Cầu nối tri thức | `defense.02@openaid.example.invalid` | Đã duyệt |
| Nhóm Đồng hành vùng núi | `defense.03@openaid.example.invalid` | Đã duyệt |
| Mái nhà sau bão | `defense.04@openaid.example.invalid` | Chờ duyệt |

Đăng nhập ở `/login` rồi mở `/organizer/dashboard`. Các địa chỉ `.invalid` không nhận được email OTP. Nếu gỡ và tạo lại bộ dữ liệu, mật khẩu thử nghiệm sẽ không còn hiệu lực.

## Vận hành từ thư mục OpenAid_BE

Dùng kết nối PostgreSQL Aiven trong `DATABASE_URL` của backend với SSL. Đợt này sử dụng tài khoản demo, tổ chức `OPENAID-DEMO` và danh mục cơ sở đã có. Không cần chạy lại seed cơ sở.

| Lệnh | Tác dụng |
| --- | --- |
| `npm run prisma:seed:defense` | Tạo dữ liệu và kiểm tra trong bộ nhớ, không kết nối DB |
| `npm run prisma:seed:defense -- --verify` | Đọc lại trên Aiven, so sánh với dấu kiểm tra lúc nhập và kiểm tra tính nhất quán |
| `npm run prisma:seed:defense -- --rehearse` | Khi chưa có đợt demo, thử thêm và gỡ trong một giao dịch rồi hủy giao dịch |
| `npm run prisma:seed:defense -- --apply` | Nạp một lần bằng giao dịch. Nếu đợt đã có, chỉ xác minh |
| `npm run prisma:seed:defense -- --rollback` | Gỡ đợt dữ liệu theo đúng ID, chỉ dùng khi muốn xóa bộ demo còn nguyên trạng |

Đợt `openaid-defense-2026-v1` gồm 1.155 bản ghi, tính cả một nhật ký nhập nội bộ. Các mốc thời gian được tính theo ngày nạp và không tự dịch chuyển khi chạy lại. Script dùng ID cố định và không cập nhật bản ghi cũ. Nếu có xung đột khóa, giao dịch thêm sẽ bị hủy.

Sau khi bạn duyệt, sửa hoặc thao tác trên dữ liệu mẫu, kiểm tra toàn vẹn có thể báo thay đổi. Khi đó script từ chối ghi đè và gỡ tự động. Nếu bản ghi mới tham chiếu đến dữ liệu demo qua khóa ngoại, việc gỡ cũng có thể bị chặn để bảo vệ dữ liệu phát sinh. Để diễn tập nhiều lần mà giữ nguyên trạng thái, chỉ xem chi tiết, tra cứu và xuất báo cáo.
