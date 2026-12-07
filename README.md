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
```
