// Vietnamese text, with the same keys as src/en.ts.
import type { Messages } from './text.ts'

const UNITS: Record<string, string> = {
  second: 'giây',
  minute: 'phút',
  hour: 'giờ',
  day: 'ngày',
  week: 'tuần',
  month: 'tháng',
  year: 'năm'
}

function dockerAge(text: string): string | null {
  if (/^less than a second/i.test(text)) return 'dưới 1 giây'
  const about = /^about an? (minute|hour)/i.exec(text)
  if (about) return `khoảng 1 ${UNITS[about[1]!.toLowerCase()]}`
  const exact = /^(\d+) (second|minute|hour|day|week|month|year)s?/i.exec(text)
  return exact ? `${exact[1]} ${UNITS[exact[2]!.toLowerCase()]}` : null
}

const STATES: Record<string, string> = {
  running: 'Đang chạy',
  restarting: 'Đang khởi động lại',
  exited: 'Đã dừng',
  paused: 'Tạm dừng',
  created: 'Chưa chạy',
  removing: 'Đang xoá',
  dead: 'Hỏng'
}

/** Docker's "Up 26 minutes (unhealthy)" as "Chạy 26 phút"; health has its own badge. */
function dockerStatus(state: string, status: string): string {
  const name = STATES[state] ?? state
  const up = /^Up (.+?)(?: \(|$)/.exec(status)
  if (state === 'running' && up) {
    const age = dockerAge(up[1]!)
    return age ? `Chạy ${age}` : name
  }
  const ended = /^(?:Exited|Restarting) \((-?\d+)\) (.+?)(?: ago)?$/.exec(status)
  if (!ended) return name
  const age = dockerAge(ended[2]!)
  return `${name} (mã ${ended[1]})${age ? `, ${age} trước` : ''}`
}

export const vi: Messages = {
  failure: {
    invalid_target: 'Địa chỉ máy chủ không hợp lệ. Sửa trong Settings → Plugins → Server Monitor.',
    timeout: 'Hết thời gian chờ. Kiểm tra mạng hoặc VPN.',
    auth: 'Không đăng nhập được bằng khoá SSH. Plugin không hỏi mật khẩu.',
    host_key: 'Khoá của máy chủ chưa được tin cậy hoặc đã đổi. Thử ssh trong terminal để kiểm tra.',
    dns: 'Không tìm thấy tên máy chủ.',
    refused: 'Máy chủ từ chối kết nối SSH.',
    unreachable: 'Không kết nối được SSH. Kiểm tra mạng hoặc VPN.',
    ssh_missing: 'Không tìm thấy lệnh ssh trên máy này.',
    probe_failed: 'Đã kết nối nhưng máy chủ không trả dữ liệu.',
    jump_unreachable: 'Không tới được máy trung gian. Kiểm tra mạng hoặc VPN.',
    jump_auth: 'Máy trung gian không chấp nhận khoá SSH của bạn. Plugin không hỏi mật khẩu.',
    jump_host_key: 'Khoá của máy trung gian chưa được tin cậy.',
    jump_host_key_changed: 'Khoá của máy trung gian đã đổi. Hỏi người quản trị trước khi chấp nhận khoá mới.',
    jump_forbidden: 'Máy trung gian không cho đi qua nó (đã tắt TCP forwarding).',
    vm_unreachable: 'Máy trung gian có trả lời nhưng không tới được VM. Kiểm tra địa chỉ, cổng và VM có đang chạy không.',
    vm_auth: 'VM không chấp nhận khoá SSH trên máy này. Máy trung gian vẫn ổn.',
    vm_host_key: 'Khoá của VM chưa được tin cậy. Máy trung gian vẫn ổn.',
    vm_host_key_changed: 'Khoá của VM đã đổi. Hỏi người quản trị trước khi chấp nhận khoá mới.'
  },
  shortFailure: {
    invalid_target: 'sai địa chỉ',
    timeout: 'mất kết nối',
    auth: 'lỗi khoá SSH',
    host_key: 'lỗi khoá máy chủ',
    dns: 'không tìm thấy máy',
    refused: 'mất kết nối',
    unreachable: 'mất kết nối',
    ssh_missing: 'thiếu lệnh ssh',
    probe_failed: 'không đọc được',
    jump_unreachable: 'mất máy trung gian',
    jump_auth: 'máy trung gian chặn',
    jump_host_key: 'lỗi khoá trung gian',
    jump_host_key_changed: 'lỗi khoá trung gian',
    jump_forbidden: 'không cho đi qua',
    vm_unreachable: 'mất VM',
    vm_auth: 'VM từ chối khoá',
    vm_host_key: 'lỗi khoá VM',
    vm_host_key_changed: 'lỗi khoá VM'
  },
  missing: {
    ports: 'cổng trên máy chủ',
    docker: 'Docker',
    processes: 'tiến trình',
    host: 'tài nguyên',
    tunnels: 'SSH forward trên máy này'
  },
  tunnel: {
    dead: 'không có gì chạy ở đầu kia',
    inactive: 'có khai báo, máy này chưa mở cổng',
    external: (host) => `tới ${host}`,
    unmapped: 'không rõ cổng đích',
    unverified: 'chưa kiểm tra được đầu kia'
  },
  badge: {
    restarting: 'khởi động lại',
    dead: 'hỏng',
    paused: 'tạm dừng',
    stopped: 'dừng',
    unhealthy: 'không khoẻ',
    starting: 'đang khởi động',
    healthy: 'khoẻ',
    running: 'chạy'
  },
  dockerStatus,
  open: {
    no_cli: 'Không tìm thấy lệnh orca. Hãy mở Server Monitor ở thanh bên phải.',
    timeout: 'Orca trả lời quá lâu. Hãy mở Server Monitor ở thanh bên phải.',
    failed: 'Không mở được panel. Hãy mở Server Monitor ở thanh bên phải.'
  },
  units: { day: ' ngày', hour: ' giờ', minute: ' phút', second: ' giây' },
  decimalPoint: ',',

  server: 'Máy chủ',
  chooseServer: 'Chọn máy chủ',
  enterOther: 'Nhập máy khác…',
  otherServer: 'Máy khác',
  otherAddress: 'Địa chỉ máy khác',
  otherInvalid: 'Nhập user@host hoặc tên trong ~/.ssh/config.',
  view: 'Xem',
  cancel: 'Huỷ',
  refresh: 'Làm mới',
  refreshing: 'Đang làm mới',
  updatedAt: (time) => `Cập nhật lúc ${time}`,
  triedAt: (time) => `Thử lúc ${time}`,
  connecting: 'Đang kết nối…',
  saveFailed: 'Không lưu được lựa chọn; lần mở sau sẽ về máy cũ.',
  loading: 'Đang tải dữ liệu máy chủ',
  noServer: 'Chưa chọn máy chủ',
  noServerHelp: 'Chọn một máy ở trên. Danh sách lấy từ ~/.ssh/config.',
  noData: 'Chưa có dữ liệu',
  noDataHelp: 'Bấm làm mới để đọc máy chủ.',
  workerSilent: 'Không lấy được dữ liệu',
  workerSilentHelp: 'Plugin không trả lời. Bấm làm mới, hoặc xem log của plugin.',
  unreadable: 'Không đọc được máy chủ',
  oldData: (time) => `Tài nguyên, Docker và tiến trình bên dưới là dữ liệu cũ lúc ${time}.`,
  partial: 'Thiếu một phần dữ liệu',
  notRead: (names) => `Không đọc được: ${names}.`,

  hostKeyHelp: 'Chạy lệnh này trong terminal, đối chiếu dấu vân tay rồi mới chấp nhận:',
  via: (jump) => `qua ${jump}`,
  addVm: 'Thêm VM qua máy trung gian…',
  vmTitle: 'VM qua máy trung gian',
  vmHelp: 'Máy này đăng nhập cả hai bằng khoá SSH của chính nó. Không ghi gì vào ~/.ssh/config.',
  jumpHost: 'Máy trung gian',
  chooseJump: 'Chọn máy trung gian',
  typeJump: 'Nhập máy trung gian khác…',
  jumpAddress: 'Địa chỉ máy trung gian',
  vmAddress: 'VM, theo địa chỉ máy trung gian thấy',
  vmPort: 'Cổng (để trống là 22)',
  vmName: 'Tên ngắn (không bắt buộc)',
  vmError: {
    jump: 'Nhập tên trong ~/.ssh/config hoặc user@host, thêm :cổng nếu cần.',
    address: 'Nhập user@host. Cổng điền ở ô riêng.',
    port: 'Nhập số từ 1 đến 65535.',
    name: 'Tối đa 40 ký tự.'
  },
  vmExists: (name) => `VM này đã có trong danh sách với tên ${name}.`,
  testAndSave: 'Thử rồi lưu',
  testing: 'Đang thử cả hai chặng…',
  testAgain: 'Thử lại',
  saveAnyway: 'Vẫn lưu',
  notConnected: 'Chưa kết nối được',
  remove: 'Xoá',
  removeVm: 'Xoá VM này',
  removeAsk: (name) => `Xoá ${name} khỏi danh sách? Không thay đổi gì trên VM.`,

  guide: 'Cách thêm máy chủ',
  guideConfig: '1. Thêm máy vào ~/.ssh/config trên máy này:',
  guideKey: '2. Nếu máy chủ còn hỏi mật khẩu, chép khoá SSH của bạn lên:',
  guideTest: '3. Thử trong terminal. Phải vào được mà không hỏi gì:',
  guideChoose: '4. Bấm nút làm mới ở trên rồi chọn máy trong danh sách.',

  resources: 'Tài nguyên',
  unknownValue: 'không đọc được',
  load: 'Tải',
  loadOf: (load, cores) => `${load} / ${cores} nhân`,
  ramAvailable: 'RAM còn dùng được',
  none: 'không có',
  disk: 'Đĩa',
  uptime: 'Hoạt động',

  forwardedPorts: 'Cổng đang forward',
  brokenCount: (n) => `${n} hỏng`,
  tunnelsUnread: 'Không đọc được SSH forward trên máy này.',
  noTunnels: 'Máy này không có SSH forward nào tới máy chủ.',
  noSs: 'Máy chủ không có lệnh ss nên không xem được cổng.',
  portsUnread: 'Không đọc được danh sách cổng trên máy chủ.',
  listening: (n) => `Đang nghe trên máy chủ (${n})`,
  notForwarded: (n) => `Chưa forward (${n})`,
  notForwardedTable: 'Cổng chưa forward',
  port: 'Cổng',
  owner: 'Tiến trình / container',
  unknownOwner: 'không rõ',
  exposed: (name) => `${name} (mở ra mạng)`,

  containers: 'Container',
  problemCount: (n) => `${n} có vấn đề`,
  noDocker: 'Máy chủ này không có lệnh docker.',
  dockerSilent: 'Docker trên máy chủ không trả lời (chưa chạy hoặc không có quyền).',
  noContainers: 'Không có container nào.',
  containerPorts: (ports) => `cổng ${ports}`,

  topCpu: 'CPU nhiều nhất',
  topRam: 'RAM nhiều nhất',
  name: 'Tên',
  running: 'Chạy',
  processesUnread: 'Không đọc được tiến trình.',
  cpuNoteLinux: '100% là một nhân, đo trong khoảng 1 giây.',
  cpuNoteMac: '100% là một nhân, trung bình gần đây do macOS tính.',

  status: {
    reading: 'đang đọc…',
    readingHelp: 'Đang đọc máy chủ, chưa có số liệu mới.',
    noServerHelp: 'Chọn máy chủ trong panel Server Monitor.',
    ports: (n) => `${n ?? '?'} port`,
    brokenPorts: (n) => `${n} port hỏng`,
    unwell: (n) => `${n} container lỗi`,
    problems: (n) => `${n} lỗi`,
    lastRead: (time) => `Đọc được lần cuối lúc ${time}.`,
    brokenList: (ports) => `Port hỏng: ${ports}.`,
    unwellList: (names) => `Container lỗi: ${names}.`
  }
}
