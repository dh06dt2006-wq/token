# FPT Chat 📱

Ứng dụng chat kiểu Claude cho điện thoại và máy tính (iOS, macOS, Windows, trình duyệt), dùng các model trên **FPT AI Marketplace**
qua endpoint OpenAI-compatible `https://token-api.fpt.ai/v1/chat/completions`.

Đây là một **PWA** (Progressive Web App): chỉ là HTML/CSS/JS tĩnh, không cần build,
không cần App Store — mở bằng trình duyệt rồi "Thêm vào màn hình chính" là dùng như app thật.

## Tính năng

**Trò chuyện**
- Giao diện kiểu Claude (tông kem/cam, chữ serif, sáng/tối theo hệ thống), tối ưu cho điện thoại.
- Trả lời **streaming** theo thời gian thực, nút **Dừng**, nút **Tiếp tục ▸** khi câu trả lời bị cắt vì hết token.
- **Nhánh hội thoại ‹ 1/2 ›**: sửa tin nhắn hay tạo lại câu trả lời đều tạo phiên bản mới, không mất bản cũ. Có thể **tạo lại với model khác**.
- **So sánh 2 model** cạnh nhau rồi chọn câu trả lời tốt hơn (menu model → ⇄).
- Tự **đặt tiêu đề**; ghim, đổi tên, nhóm theo ngày, tìm kiếm cả nội dung.
- Markdown đầy đủ: **tô màu code**, **công thức toán (KaTeX)**, bảng; khối "suy nghĩ" của model reasoning.
- Thời gian, số token, tốc độ (tok/s); 👍/👎; đọc to câu trả lời; nhập bằng giọng nói.
- Xuất Markdown, in / lưu PDF, xuất & nhập toàn bộ dữ liệu (JSON).

**Ngữ cảnh & tuỳ biến**
- **Dự án** (như Claude Projects): hướng dẫn riêng, model mặc định và **tệp kiến thức** (PDF, văn bản, code…) gửi kèm mọi cuộc trò chuyện trong dự án.
- **Đính kèm**: ảnh (cho model vision), **PDF**, **Word (.docx)**, **Excel (.xlsx)**, văn bản, code, CSV, JSON. Có thể dán từ clipboard hoặc kéo thả.
- **Phong cách trả lời**: Ngắn gọn / Giải thích kỹ / Trang trọng / Thân thiện / tự tạo.
- **Bộ nhớ**: những điều AI nên nhớ về bạn (`/nho …`, nút "Ghi nhớ", hoặc AI tự đề xuất).
- **Thư viện prompt**: gõ `/` để dùng (`/dich`, `/tomtat`, `/sualoi`, `/email`, `/review`… và prompt tự tạo).

**Công cụ (cho model hỗ trợ function calling)**
- Máy tính, ngày giờ, **tìm kiếm web** kèm trích dẫn nguồn [1][2] (cần Tavily API key), **đọc trang web**, ghi nhớ, lên lịch, tạo ảnh.
- Nếu model không hỗ trợ công cụ, app tự nhận ra và chat bình thường.
- **Artifacts**: code HTML / SVG / Mermaid có nút **Xem trước** (chạy trong khung cô lập), xem các phiên bản, sao chép, tải xuống.
- **Tạo ảnh**: `/anh <mô tả>` (chọn model ảnh trong Cài đặt → Công cụ).

**Workspace — làm việc với file/thư mục trên máy** (nút 📁 cạnh ô nhập)
- Mỗi cuộc trò chuyện gắn với **một thư mục riêng**: dự án code, thư mục chứng từ kế toán… không lẫn vào nhau.
- AI dùng các công cụ: xem cây thư mục, **tìm** trong nội dung file, **đọc** file (code, văn bản, PDF, Word, Excel), **sửa/ghi** file. Mỗi lần ghi đều hỏi bạn trước, trừ khi bạn bật "Cho AI ghi/sửa file mà không cần hỏi" cho thư mục đó.
- Mỗi workspace có thể có hướng dẫn riêng, ví dụ "dự án React + TypeScript, chạy test bằng npm test".
- Dùng được trên: app Windows, app macOS, app iPhone/iPad (chọn thư mục trong app Tệp; thư mục "FPT Chat" của app cũng hiện trong Tệp), Chrome/Edge trên máy tính. Safari / iPhone trên trình duyệt thì dùng **Truy cập từ xa** để làm việc với thư mục của máy tính.

**Kỹ năng & MCP** (nút ⭐ cạnh ô nhập, Cài đặt → Công cụ)
- **Kỹ năng** bật theo từng cuộc trò chuyện. Mỗi kỹ năng thêm hướng dẫn chuyên môn và công cụ cho AI:
  - 💻 **Lập trình**: quy trình đọc → sửa code trong workspace, **chạy thử JavaScript** trong sandbox (không có mạng, giới hạn 15 giây).
  - 📊 **Kế toán**: định khoản theo TT200/TT133; tính **VAT**, **thuế TNCN**, **khấu hao TSCĐ** (đường thẳng / số dư giảm dần), **lịch trả nợ vay**, **đọc số tiền bằng chữ**; xuất bảng ra **Excel**.
  - 🗂️ **Xử lý file & dữ liệu**: đọc CSV/Excel/Word/PDF, lọc, gộp, thống kê bằng code, xuất file kết quả (.xlsx, .csv, .md, .json…).
  - Tự tạo kỹ năng riêng, ví dụ quy trình của công ty hay mẫu báo cáo.
- **Máy chủ MCP** (Model Context Protocol): kết nối công cụ bên ngoài.
  - HTTP: có sẵn gợi ý Context7 (tài liệu lập trình), DeepWiki, GitHub.
  - Lệnh cục bộ (stdio, chỉ trên app Windows): ví dụ filesystem, git, SQLite.
- File do AI tạo hiện thành thẻ để **tải về** (hoặc lưu thẳng vào workspace).

**Truy cập từ xa — dùng máy tính từ điện thoại** (app Windows → Cài đặt → 📡 Truy cập từ xa)
- Bật trên máy tính rồi **quét mã QR** bằng camera điện thoại (cùng Wi-Fi). Điện thoại mở đúng FPT Chat của máy tính, không cần cài gì và không cần nhập API key.
- Dùng chung lịch sử chat, dự án, tác vụ, kỹ năng, máy chủ MCP. AI đọc/sửa được **file trong workspace của máy tính**. Thay đổi trên thiết bị này hiện ngay trên thiết bị kia.
- API key **không rời khỏi máy tính**: máy tính gọi API thay cho điện thoại.
- Muốn dùng khi ở ngoài: cài **Tailscale** trên cả hai máy, rồi dùng địa chỉ 100.x.x.x của máy tính.
- Kết nối trong mạng nội bộ không mã hoá, nên chỉ bật trên mạng tin cậy. Bấm "Đổi mã kết nối" để thu hồi quyền của các thiết bị đã kết nối. Trên điện thoại, nhập bằng giọng nói không dùng được qua `http://`.

**Tác vụ đã lên lịch** (như ChatGPT Tasks)
- Một lần / hằng ngày / các ngày trong tuần / mỗi N giờ. Kết quả vào cuộc trò chuyện riêng + thông báo.
- Tạo từ sidebar, bằng lệnh `/lich`, hoặc nhờ AI ("mỗi sáng 8h tóm tắt tin AI cho tôi").
- Giới hạn theo nền tảng:
  - **Trình duyệt**: chỉ chạy khi app đang mở; lần bị lỡ sẽ được chạy bù khi mở lại.
  - **Mac**: chạy đúng giờ khi app đang mở, kể cả chỉ còn biểu tượng trên thanh menu.
  - **iPhone**: iOS không cho chạy đúng giờ trong nền. App báo thông báo đúng giờ, chạy nền khi iOS cho phép, và chạy ngay khi bạn mở app.

**Riêng app iOS / macOS**
- Gọi API trực tiếp từ Swift: **không bị CORS**, không cần proxy, đọc được mọi trang web.
- API key lưu trong **Keychain**. Tuỳ chọn **khoá bằng Face ID / Touch ID**.
- Nhập giọng nói bằng bộ nhận dạng của Apple, theo **ngôn ngữ chọn trong Cài đặt** (mặc định tiếng Việt, kể cả khi iPhone để tiếng Anh). Có rung phản hồi.
- iPhone: **chia sẻ** văn bản / link / ảnh từ app khác vào FPT Chat (Share Extension); **Siri / Phím tắt**: "Hỏi FPT Chat".
- Mac: biểu tượng **thanh menu**, phím tắt toàn hệ thống **⌥Space** để hỏi nhanh, ⌘N, ⌘, ; mở cùng máy.
- Link `fptchat-app://ask?q=...&send=1` để mở app với câu hỏi (dùng trong Phím tắt / Shortcuts).

## Chạy thử trên máy tính
```bash
python3 -m http.server 8000      # hoặc: npm start
# mở http://localhost:8000
```
Lần đầu mở, app sẽ hiện **Cài đặt** → dán API key của FPT AI Marketplace → **Lưu**.

## Đưa lên điện thoại
App cần được host qua **HTTPS** (bắt buộc với PWA). Một vài cách miễn phí:

| Cách | Làm gì |
|---|---|
| **Cloudflare Pages** | Pages → Create → Connect to Git → chọn repo này, build command để trống, output `/` |
| **Netlify / Vercel** | Import repo, không cần build command |
| **GitHub Pages** | Settings → Pages → Deploy from branch (repo private cần gói trả phí) |

Sau khi có URL:
- **iPhone (Safari):** mở URL → nút Chia sẻ → **Thêm vào MH chính**
- **Android (Chrome):** mở URL → menu ⋮ → **Cài đặt ứng dụng / Thêm vào màn hình chính**

## Nếu gặp lỗi CORS
Trình duyệt chỉ gọi được API nếu server cho phép CORS. Nếu khi bấm *Kiểm tra kết nối* bạn thấy
lỗi kiểu `Failed to fetch` / `Load failed`, hãy dùng proxy nhỏ trong `proxy/worker.js`:

1. Vào Cloudflare Dashboard → **Workers & Pages** → Create Worker
2. Dán nội dung `proxy/worker.js` → Deploy
3. Trong app, đặt **Base URL** = `https://<ten-worker>.<tai-khoan>.workers.dev/v1`

Proxy chuyển tiếp request tới `token-api.fpt.ai` và thêm header CORS. Đường dẫn `/fetch?url=` giúp công cụ
"đọc trang web" chạy được trên trình duyệt: điền URL Worker vào **Cài đặt → Công cụ → Proxy đọc trang web**.
Vì `/fetch` tải được trang bất kỳ, **hãy điền `ALLOWED_ORIGINS`** để chỉ app của bạn dùng được. API key vẫn do app gửi,
proxy không lưu lại. Nên điền `ALLOWED_ORIGINS` bằng domain app của bạn để người khác không dùng ké.

## App gốc cho iOS & macOS 🍎

Thư mục `apple/` là app SwiftUI dùng chung cho **iPhone/iPad** và **Mac**. App nhúng chính
giao diện web ở trên vào WKWebView. Mọi lệnh gọi API đi qua lớp Swift (URLSession), nên
**không bị lỗi CORS** và **không cần proxy**.

### Tải bản build sẵn (không cần Mac)
Mỗi lần push, GitHub Actions (`.github/workflows/apple.yml`) build trên máy macOS và đính kèm:
- `FPTChat-macOS` → file `FPTChat-macOS.zip`
- `FPTChat-iOS-unsigned` → file `FPTChat-iOS-unsigned.ipa`

Vào tab **Actions** của repo → chọn lần chạy mới nhất có dấu ✅ → kéo xuống mục **Artifacts**.

**macOS:** giải nén → kéo `FPTChat.app` vào Applications. App chỉ được ký ad-hoc, nên lần đầu
macOS sẽ chặn. Chuột phải → **Open** → **Open**. Nếu vẫn bị chặn, vào **System Settings → Privacy & Security → Open Anyway**,
hoặc chạy `xattr -cr /Applications/FPTChat.app` trong Terminal.

**iPhone:** file `.ipa` chưa ký, phải ký bằng Apple ID của bạn trước khi cài:
1. Cài [Sideloadly](https://sideloadly.io) (Windows hoặc Mac), cắm iPhone vào máy bằng cáp.
2. Kéo file `.ipa` vào Sideloadly, nhập Apple ID → **Start**.
3. Trên iPhone: **Cài đặt → Cài đặt chung → VPN & Quản lý thiết bị** → tin cậy Apple ID của bạn.
4. iOS 16 trở lên: bật **Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển**.

Nếu Sideloadly báo lỗi khi ký (thường do Share Extension / App Group với Apple ID miễn phí), bật
**Advanced Options → Remove app extensions** rồi cài lại. App vẫn chạy đủ, chỉ mất mục "Chia sẻ → FPT Chat".

Với Apple ID miễn phí, app hết hạn sau **7 ngày**, khi đó cần ký lại. Tài khoản Apple Developer
($99/năm) cho thời hạn 1 năm và có thể phát hành qua TestFlight.

### Tự build bằng Xcode (cần máy Mac)
```bash
brew install xcodegen
cd apple && xcodegen generate
open FPTChat.xcodeproj
```
- **Mac:** chọn scheme `FPTChat_macOS` → ⌘R.
- **iPhone:** chọn scheme `FPTChat_iOS`, cắm iPhone vào, vào **Signing & Capabilities** chọn Team
  (Apple ID của bạn) cho cả `FPTChat_iOS` và `FPTChatShare`, đổi Bundle Identifier / App Group
  (`group.com.local.fptchat`, khai báo trong `project.yml` và `apple/Shared/SharedStore.swift`) nếu báo trùng → ⌘R.

Web app (`index.html`, `app.js`, …) vẫn là một bộ code duy nhất. Sửa web là cả bản PWA lẫn app gốc
đều được cập nhật ở lần build tiếp theo.

## App cho Windows 🪟
Thư mục `desktop/` là app Windows (Electron) chạy chính web app này. Giống app iOS/macOS, app Windows:
- gọi API qua lớp native nên **không bị CORS**, không cần proxy (đọc trang web bằng công cụ `fetch_url` cũng vậy);
- lưu API key **mã hoá bằng Windows DPAPI**, không để trong bộ nhớ web;
- có **biểu tượng ở khay hệ thống**. Bấm ✕ chỉ ẩn cửa sổ, tác vụ đã lên lịch vẫn chạy đúng giờ. Muốn tắt hẳn: chuột phải icon ở khay → Thoát;
- có phím tắt toàn cục **Alt+Space** để hỏi nhanh, Ctrl+N tạo chat mới, Ctrl+, mở Cài đặt;
- có thông báo Windows, in / lưu PDF và lưu file xuất ra máy;
- có tuỳ chọn mở cùng Windows (Cài đặt → Mở cùng máy);
- mở được qua link `fptchat-app://ask?q=…`.

Nhập bằng giọng nói trên Windows dùng model speech-to-text của FPT: điền ô "Model nhận giọng nói" trong Cài đặt.

### Tải bản build sẵn
1. Vào tab **Actions** của repo → workflow **Windows app** → lần chạy mới nhất → tải artifact **FPTChat-Windows** (file zip).
2. Giải nén ra, chọn một trong hai:
   - `FPTChat-Windows-Setup.exe`: bản cài đặt, có shortcut trên Desktop và Start Menu;
   - `FPTChat-Windows-Portable.exe`: chạy luôn, không cần cài.
3. Bản cài chưa được ký số nên Windows SmartScreen sẽ báo *"Windows protected your PC"*. Bấm **More info → Run anyway**.

### Tự chạy / build từ mã nguồn
```bash
cd desktop
npm install
npm start        # chạy app ở chế độ phát triển
npm run dist     # build bản cài (chạy trên Windows) → desktop/dist/
```

## Bảo mật
API key đã lưu chỉ hiện phần đầu và cuối (ví dụ `sk-abc••••••••wxyz`). Trên trình duyệt, API key được lưu trong `localStorage` trên chính máy bạn. Trong app iOS/macOS, key nằm trong Keychain; trong app Windows, key được mã hoá bằng DPAPI. Đừng chia sẻ
URL app kèm máy đã đăng nhập, và đừng commit API key vào repo.

## Kiểm thử
```bash
npm install && npx playwright install chromium
npm test        # 24 kiểm thử end-to-end với API giả lập

# App Windows (Electron) với API giả lập; trên Linux không có màn hình thì thêm xvfb-run -a
(cd desktop && npm install) && npm run test:desktop
```
GitHub Actions chạy các bộ kiểm thử này và build app iOS/macOS/Windows mỗi lần push.

## Cấu trúc
```
index.html            giao diện
style.css             style kiểu Claude
app.js                khởi động
js/                   chat, API, cây hội thoại, IndexedDB, công cụ, sidebar, cài đặt
js/features/          dự án, bộ nhớ, phong cách, prompt, file, artifacts, giọng nói, lịch tác vụ,
                      workspace, kỹ năng, sandbox chạy code, Excel/Word, MCP, truy cập từ xa
vendor/               highlight.js, KaTeX, pdf.js, mermaid, qrcode-generator (đặt sẵn, không dùng CDN)
tests/                kiểm thử end-to-end (node:test + Playwright, API giả lập)
sw.js                 service worker (cache giao diện)
manifest.webmanifest  thông tin PWA
icons/                icon app
proxy/worker.js       CORS proxy (tuỳ chọn) cho Cloudflare Workers
apple/                app gốc iOS + macOS (SwiftUI, XcodeGen)
desktop/              app Windows (Electron): main.js, preload.js (cầu nối), tasks.js (lịch chạy nền),
                      fsops.js (workspace), mcp.js (MCP stdio), remote.js (truy cập từ xa)
.github/workflows/    build app iOS/macOS/Windows trên GitHub Actions
```
