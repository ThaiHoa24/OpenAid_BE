# Hiệu năng tải dữ liệu OpenAid

## Kết quả

Với 41 luồng đọc, tổng số truy vấn giảm từ 301 còn 77, tương đương 74,4%. Trung vị thời gian xử lý mỗi luồng giảm từ 793 ms xuống 204 ms. Cả 41 cặp kết quả khớp sau khi chuẩn hóa thứ tự các phần tử. Bảng có cả những luồng đã chỉ cần một truy vấn từ đầu.

Trên trình duyệt cục bộ, lần kiểm tra với khách truy cập mất khoảng 589 ms từ khi chọn thẻ chiến dịch nước sạch Bến Tre đến khi thấy nút Tổng quan chiến dịch. Nhật ký và chuyến xe hoàn tất sau đó. Đã mở cả bốn tab phụ và kiểm tra chuyến XE-DEMO-04 có hai điểm phát.

## Cách đo và giới hạn

- Chạy mã backend trên máy phát triển, kết nối PostgreSQL trên Aiven trong một giao dịch chỉ đọc ở mức Repeatable Read. Mỗi luồng chạy một lần với bản cũ rồi một lần với bản mới trên cùng dữ liệu. Bản cũ dùng cách tải quan hệ bằng các truy vấn riêng của Prisma. Truy vấn phân trang dùng 12 dòng khi có tham số phân trang.
- Đếm lệnh SQL do Prisma gửi, đo thời gian tại lớp dịch vụ, riêng dòng sổ kho đo tại repository. Thời gian gồm đường truyền tới Aiven. Các lệnh trong cùng giao dịch dùng chung kết nối nên phép đo này có thể khác khi dùng nhiều kết nối song song.
- So sánh dữ liệu JSON sau khi sắp xếp khóa và phần tử mảng. Phép so sánh này không kiểm tra thứ tự hiển thị. Thời gian còn phụ thuộc mạng, bộ đệm và thứ tự chạy.
- Bảng không bao gồm thời gian mở kết nối ban đầu, middleware xác thực HTTP, tải ảnh, khởi động máy chủ hay hiển thị trình duyệt. Không dùng các số này để cam kết thời gian tải trên production. Chưa đo các thao tác ghi, tải tệp và thời gian mô hình AI sinh câu trả lời.

| Luồng đọc | Truy vấn trước | Truy vấn sau | Trước (ms) | Sau (ms) |
|---|---:|---:|---:|---:|
| Chi tiết chiến dịch | 11 | 2 | 1486 | 295 |
| Chuyến xe của chiến dịch | 16 | 1 | 2094 | 153 |
| Nhật ký chiến dịch công khai | 3 | 1 | 412 | 134 |
| Đơn tình nguyện của tôi | 4 | 1 | 544 | 138 |
| Chiến dịch trên trang chủ | 1 | 1 | 139 | 136 |
| Khám phá chiến dịch | 6 | 2 | 817 | 215 |
| Danh sách chiến dịch đầy đủ | 11 | 2 | 1419 | 359 |
| Nhu cầu hiện vật của chiến dịch | 14 | 2 | 1006 | 203 |
| Lịch sử quyên góp cá nhân | 6 | 2 | 793 | 205 |
| Tra cứu mã vận đơn | 9 | 2 | 1065 | 276 |
| Tổng quan tổ chức | 3 | 2 | 342 | 208 |
| Bộ chọn chiến dịch của tổ chức | 3 | 2 | 270 | 204 |
| Chiến dịch của tổ chức | 6 | 3 | 673 | 272 |
| Tình nguyện viên của tổ chức | 8 | 3 | 928 | 272 |
| Quyên góp của tổ chức | 8 | 3 | 934 | 276 |
| Lô hàng của tổ chức | 8 | 2 | 910 | 204 |
| Thẻ chuyến xe trong bảng điều phối | 7 | 2 | 800 | 212 |
| Chuyến xe của tổ chức kèm chi tiết | 19 | 2 | 2299 | 224 |
| Minh chứng của tổ chức | 7 | 3 | 790 | 272 |
| Thông tin chung của chiến dịch trong bàn điều phối | 3 | 3 | 401 | 270 |
| Nhu cầu và vị trí tình nguyện trong bàn điều phối | 7 | 2 | 874 | 202 |
| Thống kê theo chiến dịch | 19 | 5 | 2043 | 536 |
| Mở lô hàng và điểm phát của chuyến xe | 19 | 1 | 2194 | 139 |
| Tổng quan Admin | 1 | 1 | 141 | 66 |
| Danh sách chiến dịch Admin | 1 | 1 | 138 | 75 |
| Chi tiết chiến dịch Admin | 8 | 1 | 909 | 141 |
| Danh sách người dùng Admin | 4 | 2 | 525 | 198 |
| Danh sách tổ chức Admin | 2 | 2 | 261 | 198 |
| Đọc sổ kho của tổ chức ở lớp truy vấn | 4 | 1 | 530 | 138 |
| Lô hàng theo chiến dịch | 9 | 2 | 997 | 291 |
| Quyên góp theo chiến dịch | 9 | 3 | 817 | 319 |
| Tình nguyện viên theo chiến dịch | 8 | 3 | 815 | 354 |
| Trang tình nguyện viên của một chiến dịch | 5 | 1 | 417 | 146 |
| Trang quyên góp của một chiến dịch | 6 | 1 | 622 | 142 |
| Tra cứu một chuyến xe theo ID | 17 | 2 | 1546 | 212 |
| Minh chứng nội bộ theo chuyến | 10 | 2 | 1043 | 273 |
| Biên bản phân phối theo chuyến | 7 | 1 | 598 | 136 |
| Danh mục khu vực | 1 | 1 | 132 | 132 |
| Danh mục hiện vật | 1 | 1 | 132 | 130 |
| Danh mục đơn vị tính | 1 | 1 | 130 | 132 |
| Vị trí tình nguyện theo chiến dịch | 9 | 2 | 659 | 200 |

## Triển khai và kiểm tra

1. Triển khai backend trước. Bản build chạy `prisma generate` để bật tính năng thử nghiệm `relationJoins` trên Prisma 6. Không thay đổi bảng hoặc chạy lại seed.
2. Triển khai frontend. Bộ nhớ đệm mới trong tab giữ chi tiết chiến dịch công khai 10 giây, danh sách khám phá 15 giây và danh mục 60 giây. Ghi thành công sẽ xóa bộ đệm này. Những GET có xác thực chỉ dùng chung khi đang chạy và trùng phiên, URL cùng tham số.
3. Đo lần đầu sau khi máy chủ nghỉ và các lần mở tiếp theo riêng biệt. Dùng Network để xem thời gian chờ phản hồi của từng API, đối chiếu với thời gian xử lý trong log NestJS. Đo từ thao tác bấm đến khi thấy nội dung chính. Ghi riêng lúc hoàn tất ảnh và các tab phụ.
4. Kiểm tra tìm kiếm, đổi chiến dịch, phân trang, đổi tài khoản và làm mới sau khi ghi trên môi trường thử nghiệm. Nếu production vẫn chậm, so sánh độ trễ giữa máy chủ API và Aiven, thời gian khởi động máy chủ, số kết nối đang sử dụng và thời gian chờ trước phản hồi HTTP.
