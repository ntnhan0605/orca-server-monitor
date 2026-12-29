# Server Monitor

Panel ở thanh bên của Orca cho một máy chủ Linux hoặc macOS qua SSH: cổng nào đang forward về máy này, container Docker, tiến trình tốn CPU/RAM nhất và tài nguyên máy. Chỉ đọc: không cài, không ghi, không điều khiển Docker, tiến trình hay tunnel.

- Chọn máy ở đầu panel. Danh sách lấy từ các `Host` cụ thể trong `~/.ssh/config` (kể cả `Include`) và máy mặc định (nếu có đặt trong Settings); các tên trỏ về cùng user, host, port được gộp lại, máy chỉ dùng cho Git bị bỏ qua. Có thể nhập `user@host` khác.
- Chỉ kết nối tới máy đang chọn, bằng khoá, không hỏi mật khẩu. Lựa chọn được nhớ lại; đổi máy mặc định trong Settings → Plugins → Server Monitor sẽ thay lựa chọn đó.
- Tự làm mới 10 giây sau lần trước, chỉ khi panel đang hiện. Mỗi lần dùng một kết nối SSH và không chạy chồng nhau.

Thanh trạng thái (bên trái) hiện tóm tắt máy đang chọn, ví dụ `dev-box · 11 port · RAM 54%`, kể cả khi panel đóng: cập nhật mỗi phút, thưa dần tới 8 phút khi không đọc được máy chủ. Rê chuột để xem giờ cập nhật và lỗi.

## Cài đặt

```sh
orca plugin install ntnhan0605/orca-server-monitor
```

Cần Orca 1.4.300 trở lên. Plugin chạy code riêng trên máy của bạn với quyền của tài khoản đang dùng (để gọi `ssh`, `lsof` và `ps`), nên Orca sẽ hỏi duyệt trước khi bật.

## How it works

- `src/worker.ts` answers `monitor.refresh`; overlapping calls share one run.
- `src/collect.ts` runs `ssh` once with the fixed script in `src/probe.ts` on stdin, plus `lsof`, `ps` and `ssh -G` on this Mac (`ssh -G` resolves aliases and does not connect).
- `src/hosts.ts` reads host names from the SSH config and merges them with `ssh -G`.
- `src/parse-server.ts`, `src/parse-macos.ts` and `src/parse-local.ts` parse the output, `src/join.ts` matches tunnels to listeners.
- `src/monitor.ts` schedules the background refresh and `src/summary.ts` words the status bar item. The panel and the status bar share one collector, so their runs never overlap.
- `src/panel.tsx` draws the snapshot; its text helpers are in `src/format.ts`.

The probe sends back short process names, never command lines or environments. A tunnel counts when its destination resolves to the same host and port as the target, or when its connection goes to that address.

Limits:

- A host without `docker` or `ss` shows its other sections and says what is missing. On macOS the CPU share is the system's own recent average, not a 1 s sample.
- A server typed by hand stays in the list only while it is selected; add it to `~/.ssh/config` to keep it.
- Without root the server hides the process of other users' ports. Those show the publishing container, else "không rõ".
- SOCKS (`-D`), remote (`-R`) and Unix-socket forwards are not listed.
- A forward added later through a control socket (`ssh -O forward`) shows "không rõ cổng đích".
- Only forwards held by `ssh` processes are found, not ones made by other apps.

## Develop

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
```

Tests and check scenarios use `src/fixtures.ts` and never connect to a server.

## Giấy phép

[MIT](LICENSE): được tự do dùng, sửa và chia sẻ, miễn là giữ lại ghi chú bản quyền.
