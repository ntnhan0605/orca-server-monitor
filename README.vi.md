# Server Monitor

[English](README.md) · **Tiếng Việt**

Theo dõi máy chủ dev từ xa ngay trong thanh bên của Orca, qua chính SSH bạn đang dùng: cổng nào đang forward, container Docker, tiến trình tốn CPU/RAM nhất và tài nguyên máy. Chỉ đọc: không cài, không ghi, không điều khiển Docker, tiến trình hay tunnel.

- **Panel:** chọn máy ở đầu panel. Tự làm mới 10 giây sau lần trước, chỉ khi panel đang hiện.
- **Thanh trạng thái (bên trái):** ví dụ `dev-server · 4 port · RAM 43%`, kể cả khi panel đóng. Bấm vào để mở panel. Cập nhật mỗi phút, thưa dần tới 8 phút khi không đọc được máy chủ.
- **Ngôn ngữ:** theo ngôn ngữ của Orca. Muốn cố định thì chọn Tiếng Việt ở Settings → Plugins → Server Monitor → Language.
- **Kết nối:** chỉ tới máy đang chọn, bằng khoá SSH, không hỏi mật khẩu.

## Cài đặt

Cần Orca 1.4.300 trở lên.

```sh
orca plugin install ntnhan0605/orca-server-monitor
```

Plugin chạy code riêng trên máy của bạn với quyền của tài khoản đang dùng (để gọi `ssh`, `lsof`, `ps`, và lệnh `orca plugin open` khi bạn bấm vào thanh trạng thái), nên Orca sẽ hỏi duyệt trước khi bật.

## Thêm máy chủ

Plugin đọc danh sách máy từ `~/.ssh/config`, không cần khai báo ở đâu khác.

1. Thêm máy vào `~/.ssh/config` trên máy đang chạy Orca:

   ```
   Host dev-server
     HostName 192.0.2.10
     User dev
   ```

   Thêm `Port 2222` nếu không dùng cổng 22, `IdentityFile ~/.ssh/ten_khoa` nếu dùng khoá riêng, hoặc `ProxyJump ten-may-trung-gian` nếu phải đi qua máy khác.

2. Plugin chỉ đăng nhập bằng khoá SSH, không hỏi mật khẩu. Nếu chưa có khoá, tạo bằng `ssh-keygen -t ed25519`, rồi chép lên máy chủ:

   ```sh
   ssh-copy-id dev-server
   ```

   Khoá có mật khẩu thì nạp trước bằng `ssh-add` (trên macOS: `ssh-add --apple-use-keychain ~/.ssh/ten_khoa`).

3. Chạy `ssh dev-server` một lần trong terminal để xác nhận khoá của máy chủ. Lần sau phải vào được mà không hỏi gì.

4. Trong panel **Server Monitor**, bấm nút làm mới rồi chọn máy trong danh sách.

Không thấy máy trong danh sách? Các mẫu có `*`, `?` hoặc `!` và máy chỉ dùng cho Git (user `git`, GitHub, GitLab…) được bỏ qua; các tên trỏ về cùng một máy được gộp thành một dòng.

### VM sau máy trung gian (jump host)

Trong danh sách máy, chọn **Thêm VM qua máy trung gian…**, chọn máy trung gian rồi nhập VM dạng `user@host`, theo địa chỉ mà máy trung gian thấy. **Thử rồi lưu** kết nối một lần rồi lưu VM; nếu chưa kết nối được bạn vẫn có thể lưu. VM đã lưu nằm dưới máy trung gian của nó, xoá bằng nút thùng rác. Chúng chỉ được lưu trong cài đặt của plugin, không ghi vào `~/.ssh/config`.

Máy đã có `ProxyJump` trong `~/.ssh/config` thì không cần thêm; panel hiện "qua" máy trung gian nào.

Máy của bạn đăng nhập cả hai bằng khoá SSH của chính nó. Khoá không bị chép hay chuyển tiếp đi đâu, và khoá của máy chủ luôn được kiểm tra.

| Panel báo | Cách xử lý |
| --- | --- |
| Không đăng nhập được bằng khoá SSH | Làm lại bước 2 |
| Khoá của máy chủ chưa được tin cậy hoặc đã đổi | Chạy `ssh` trong terminal; nếu báo khoá đã đổi, hỏi người quản trị trước khi chấp nhận |
| Không tới được máy trung gian, hoặc nó không chấp nhận khoá | Lỗi ở chặng đầu: kiểm tra VPN, hoặc thử `ssh jump-host` |
| VM không chấp nhận khoá SSH | Lỗi ở chặng sau: thêm khoá công khai của bạn vào VM, ví dụ `ssh-copy-id -o ProxyJump=jump-host user@vm` |
| Hết thời gian chờ, không kết nối được | Kiểm tra mạng hoặc VPN |
| Docker trên máy chủ không trả lời | Docker chưa chạy, hoặc tài khoản SSH chưa có quyền dùng Docker |

## Giấy phép

[MIT](LICENSE)
