# FPT Chat 📱

Ứng dụng chat kiểu Claude cho điện thoại, dùng các model trên **FPT AI Marketplace**
qua endpoint OpenAI-compatible `https://token-api.fpt.ai/v1/chat/completions`.

Đây là một **PWA** (Progressive Web App): chỉ là HTML/CSS/JS tĩnh, không cần build,
không cần App Store — mở bằng trình duyệt rồi "Thêm vào màn hình chính" là dùng như app thật.

## Tính năng
- Giao diện giống Claude (tông kem/cam, chữ serif, sáng/tối theo hệ thống), tối ưu cho điện thoại
- Trả lời **streaming** theo thời gian thực, có nút **Dừng**
- Chọn model từ danh sách `/v1/models` (hoặc gõ tên model tuỳ ý)
- Lịch sử trò chuyện lưu trên máy, tìm kiếm, xoá, xuất JSON
- Markdown: code block (nút sao chép), bảng, danh sách, trích dẫn, link…
- Hiển thị phần **suy nghĩ** của model reasoning (`<think>` hoặc `reasoning_content`, ví dụ DeepSeek-R1)
- Đính kèm **ảnh** (cho model vision), tự nén ảnh trước khi gửi
- Sửa tin nhắn, tạo lại câu trả lời, system prompt, temperature, max tokens
- Chạy offline phần giao diện (service worker)

## Chạy thử trên máy tính
```bash
python3 -m http.server 8000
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

Proxy chỉ chuyển tiếp request tới `token-api.fpt.ai` và thêm header CORS; API key vẫn do app gửi,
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
  (Apple ID của bạn), đổi Bundle Identifier nếu báo trùng → ⌘R.

Web app (`index.html`, `app.js`, …) vẫn là một bộ code duy nhất. Sửa web là cả bản PWA lẫn app gốc
đều được cập nhật ở lần build tiếp theo.

## Bảo mật
API key được lưu trong `localStorage` của trình duyệt trên chính điện thoại bạn. Đừng chia sẻ
URL app kèm máy đã đăng nhập, và đừng commit API key vào repo.

## Cấu trúc
```
index.html            giao diện
style.css             style kiểu Claude
app.js                logic chat, streaming, lịch sử, cài đặt
markdown.js           bộ render Markdown nhỏ, an toàn (escape HTML)
sw.js                 service worker (cache giao diện)
manifest.webmanifest  thông tin PWA
icons/                icon app
proxy/worker.js       CORS proxy (tuỳ chọn) cho Cloudflare Workers
apple/                app gốc iOS + macOS (SwiftUI, XcodeGen)
.github/workflows/    build app iOS/macOS trên GitHub Actions
```
