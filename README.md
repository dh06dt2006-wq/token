# Luna 📱

Ứng dụng chat AI cho điện thoại và máy tính (iOS, macOS, Windows, trình duyệt), **kết nối nhiều nguồn AI cùng lúc**:
FPT AI Marketplace, OpenAI, Claude (Anthropic), Gemini, OpenRouter, Groq, DeepSeek, Mistral, xAI, model chạy trên máy
(Ollama, LM Studio) hoặc bất kỳ API chuẩn OpenAI nào. *(Trước đây app tên là "FPT Chat".)*

Đây là một **PWA** (Progressive Web App): chỉ là HTML/CSS/JS tĩnh, không cần build,
không cần App Store — mở bằng trình duyệt rồi "Thêm vào màn hình chính" là dùng như app thật.

## Tính năng

**Nhiều nguồn AI** (Cài đặt → 🌐 Nguồn AI khác)
- **Nguồn chính** là Base URL + API key ở mục Kết nối (mặc định FPT AI Marketplace `https://token-api.fpt.ai/v1`).
- Bấm **+ Thêm nguồn** → chọn mẫu có sẵn (OpenAI, Claude, Gemini, OpenRouter, Groq, DeepSeek, Mistral, xAI, Ollama, LM Studio)
  hoặc *Tuỳ chỉnh* → dán API key → **Kiểm tra** → **Thêm nguồn**. Có thể tắt tạm hoặc xoá từng nguồn.
- Model của mọi nguồn hiện chung trong menu chọn model, **nhóm theo nguồn**; mỗi câu trả lời ghi rõ "model · nguồn".
  So sánh 2 model, tạo lại với model khác, tác vụ định kỳ, truy cập từ xa và danh sách model được phép đều dùng được với mọi nguồn.
- **Claude** dùng Messages API riêng của Anthropic (`/v1/messages`, streaming, công cụ, ảnh); các nguồn khác dùng chuẩn OpenAI
  (`/chat/completions`, `/models`).
- **Ollama / LM Studio** trên máy không cần key. Với Ollama trên trình duyệt cần cho phép CORS: `OLLAMA_ORIGINS=* ollama serve`.
- API key lưu trong Keychain (iOS/macOS), kho bảo mật của Windows, hoặc trên trình duyệt (mã hoá nếu bật mật khẩu bảo vệ dữ liệu).

**Trò chuyện**
- Giao diện kiểu Claude (tông kem/cam, chữ serif, sáng/tối theo hệ thống), tối ưu cho điện thoại.
- Trả lời **streaming** theo thời gian thực, nút **Dừng**, nút **Tiếp tục ▸** khi câu trả lời bị cắt vì hết token.
- **Nhánh hội thoại ‹ 1/2 ›**: sửa tin nhắn hay tạo lại câu trả lời đều tạo phiên bản mới, không mất bản cũ. Có thể **tạo lại với model khác**.
- **So sánh 2 model** cạnh nhau rồi chọn câu trả lời tốt hơn (menu model → ⇄).
- Tự **đặt tiêu đề**; ghim, đổi tên, nhóm theo ngày, tìm kiếm cả nội dung.
- Markdown đầy đủ: **tô màu code**, **công thức toán (KaTeX)**, bảng; khối "suy nghĩ" của model reasoning.
- Thời gian, số token, tốc độ (tok/s); 👍/👎; đọc to câu trả lời; nhập bằng giọng nói.
- **Tìm trong cuộc trò chuyện** (🔍 hoặc Ctrl/⌘+F): tìm không cần gõ dấu, ↑ ↓ để chuyển kết quả.
- **Nhãn** cho cuộc trò chuyện (⋯ → Gắn nhãn): lọc bằng chip trong sidebar hoặc gõ `#nhãn` vào ô tìm kiếm.
- Xuất Markdown, in / lưu PDF, xuất & nhập toàn bộ dữ liệu (JSON).

**Giọng nói tiếng Việt**
- **Đọc to chuẩn tiếng Việt** bằng giọng có sẵn trên máy (miễn phí, không gửi dữ liệu đi). App tự đọc đúng số, tiền ("1.250.000 đ" → "một triệu hai trăm năm mươi nghìn đồng"), ngày giờ, phần trăm, số thập phân ("3,5" → "ba phẩy năm"), khoảng ("5-7" → "năm đến bảy"), số điện thoại, đơn vị (km, kg, °C…) và chữ viết tắt (TP.HCM, UBND, v.v.).
- Cài đặt → 🔊 Giọng đọc tiếng Việt: chọn giọng, tốc độ, cao độ, nghe thử, hướng dẫn cài thêm giọng cho Windows / iPhone / Mac / Android. App tự ưu tiên giọng tự nhiên (Natural / Nâng cao) nếu máy có.
- **Hội thoại bằng giọng nói** (nút 🎧): nói → app tự nhận biết khi bạn ngừng nói → gửi → đọc câu trả lời → nghe tiếp, không cần chạm. Chạm vòng tròn để ngắt khi AI đang nói. Các lượt nói vẫn được lưu vào lịch sử.

**Subagent song song** (Cài đặt → Công cụ)
- Khi gặp việc lớn tách được thành nhiều phần độc lập (nghiên cứu nhiều chủ đề, đọc/sửa nhiều file, so sánh nhiều phương án…),
  AI tự giao từng phần cho một **subagent**; các subagent **chạy cùng lúc**, mỗi cái có vòng công cụ riêng (tìm web, workspace,
  máy tính, kỹ năng, MCP…), rồi AI chính tổng hợp thành một câu trả lời. Tiến độ từng subagent hiện ngay trong câu trả lời.
- Cài đặt: bật/tắt, **số subagent chạy cùng lúc** (1–6, mặc định 3), **model cho subagent** (để trống = model đang chat; có thể chọn model rẻ hơn).
- Subagent không tự tạo subagent khác, không lên lịch tác vụ, không ghi bộ nhớ. Được ghi/sửa file workspace nhưng **mỗi lần vẫn hỏi bạn**
  (trừ khi workspace bật tự ghi); các lần sửa cùng một file được xếp hàng để không mất thay đổi. Hộp xác nhận ghi rõ subagent nào đang hỏi.
- Nút Dừng dừng tất cả. Danh sách model được phép và hạn mức sử dụng áp dụng cho cả subagent (mỗi subagent tốn token riêng).

**Nghiên cứu sâu** (chip 🔬 cạnh ô nhập, hoặc `/nghiencuu <câu hỏi>`; cần Tavily API key)
- AI tự lập kế hoạch 3–6 truy vấn, tìm kiếm, đọc kỹ các trang tốt nhất (app iOS/macOS/Windows hoặc khi có proxy), đánh giá chỗ còn thiếu rồi tìm thêm một vòng.
- Kết quả là **báo cáo** có tóm tắt, các phần, kết luận và **trích dẫn [n]** kèm danh sách nguồn. Từng bước hiện ra khi đang chạy; bấm Dừng bất cứ lúc nào.

**Soạn thảo & chia sẻ**
- **Canvas** (⋯ trên câu trả lời → Mở trong Canvas): sửa trực tiếp bên cạnh khung chat; **bôi đen một đoạn rồi nhập yêu cầu** để AI chỉ viết lại đoạn đó; nút nhanh Ngắn hơn / Dài hơn / Trang trọng / Thân thiện / Sửa chính tả / Dịch Anh ↔ Việt; lưu các phiên bản để khôi phục.
- **Chia sẻ** (⋯ của cuộc trò chuyện → Chia sẻ): tạo **một file HTML độc lập** đẹp, sáng/tối, **không chứa script**, tuỳ chọn kèm phần suy nghĩ; hoặc sao chép dạng văn bản.

**Quản lý sử dụng**
- **Model được phép** (Cài đặt → 🔒): chỉ những model được tick mới hiện trong menu và được gửi tới API. Có thể áp dụng cả cho model ảnh / giọng nói, và đặt **mã quản trị** để khoá cài đặt này.
- **Thống kê & hạn mức** (Cài đặt → 📊): token và số lượt theo ngày (biểu đồ 30 ngày) và theo model; nhập **bảng giá** (đ / 1 triệu token) để app tính **chi phí**; đặt **hạn mức tháng** theo token hoặc VNĐ: cảnh báo ở 80%, có thể **chặn gửi** khi hết. Xuất CSV.
- Trên điện thoại dùng **Truy cập từ xa**, máy tính kiểm tra danh sách model của chính nó, nên điện thoại không vượt qua được. Trên một thiết bị dùng riêng, mã quản trị chỉ là khoá mềm: người có quyền xoá dữ liệu trình duyệt vẫn đặt lại được.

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
- Dùng được trên: app Windows, app macOS, app iPhone/iPad (chọn thư mục trong app Tệp; thư mục "Luna" của app cũng hiện trong Tệp), Chrome/Edge trên máy tính. Safari / iPhone trên trình duyệt thì dùng **Truy cập từ xa** để làm việc với thư mục của máy tính.

**Workspace GitHub — làm việc thẳng trên repo, tự commit** (nút 📁 → Kết nối repo GitHub…)
1. Tạo token tại github.com → Settings → Developer settings → **Personal access tokens → Fine-grained tokens** → chọn repo →
   quyền **Contents: Read and write** (thêm **Pull requests: Read and write** nếu muốn tạo PR từ Luna).
2. Dán vào **Cài đặt → Công cụ → GitHub token** → *Kiểm tra token*.
3. Nút 📁 → **Kết nối repo GitHub…** → nhập `owner/repo` hoặc link repo → chọn **nhánh gốc** → Kết nối.
- AI đọc, tìm, sửa, tạo file trong repo bằng các công cụ workspace như với thư mục trên máy (mỗi lần ghi vẫn hỏi bạn).
- Mỗi cuộc trò chuyện có **nhánh riêng `luna/…`** tách từ nhánh gốc. **Sau mỗi lượt trả lời có thay đổi**, Luna tự **commit**
  tất cả file đã sửa thành một commit lên nhánh đó; câu trả lời hiện "📦 Đã commit … · mã commit" (bấm để xem trên GitHub).
  Nhánh gốc không bao giờ bị sửa.
- Menu 📁: mở nhánh trên GitHub, **Tạo Pull Request** vào nhánh gốc, commit lại thay đổi đang chờ (nếu lần trước lỗi), hoặc bỏ thay đổi.
- Nếu người khác push lên nhánh `luna/…` ở file khác, commit tiếp theo nằm trên commit của họ; nếu đụng cùng file, Luna giữ lại thay đổi và báo.
- Chạy được trên mọi nền tảng (kể cả trình duyệt và iPhone) vì chỉ dùng GitHub API. Điện thoại dùng Truy cập từ xa thì máy tính
  gắn token của nó. Giới hạn: file tối đa 5 MB; tìm kiếm nội dung quét tối đa 150 file mỗi lần; AI không chạy được lệnh build/test của repo.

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
- Bật trên máy tính rồi **quét mã QR** bằng camera điện thoại (cùng Wi-Fi). Điện thoại mở đúng Luna của máy tính, không cần cài gì và không cần nhập API key.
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

**Chạy nền trên iPhone** (Cài đặt → Công cụ → "Tiếp tục trả lời khi Luna chạy nền", mặc định bật)
- Khoá máy hay chuyển sang app khác trong lúc Luna đang trả lời: câu trả lời vẫn chạy tiếp đến xong (cả công cụ, subagent, nghiên cứu sâu, tự commit GitHub) và báo **thông báo** "Luna đã trả lời xong".
- Cách làm: chỉ trong lúc đang trả lời, Luna phát một âm thanh im lặng (trộn với nhạc của bạn, không ngắt, không hiện trên màn hình khoá) để iOS không dừng app; trả lời xong là tắt. Tốn pin hơn một chút trong lúc chờ.
- Dự phòng: nếu iOS vẫn sắp dừng app (ví dụ cuộc gọi chiếm âm thanh), phần còn lại của câu trả lời được chuyển cho iOS tải nốt ở nền — kể cả khi app đã bị đóng. Mở lại Luna là câu trả lời đầy đủ hiện ra. Các bước công cụ chưa chạy thì phải Tạo lại.
- Cách giữ app chạy bằng âm thanh dùng tốt khi tự build bằng Xcode; App Store/TestFlight thường không duyệt cách này. Sau khi cập nhật, chạy lại `cd apple && ./setup.sh` (project có thêm quyền chạy nền "audio").

**Riêng app iOS / macOS**
- Gọi API trực tiếp từ Swift: **không bị CORS**, không cần proxy, đọc được mọi trang web.
- API key lưu trong **Keychain**. Tuỳ chọn **khoá bằng Face ID / Touch ID**.
- Nhập giọng nói bằng bộ nhận dạng của Apple, theo **ngôn ngữ chọn trong Cài đặt** (mặc định tiếng Việt, kể cả khi iPhone để tiếng Anh). Có rung phản hồi.
- iPhone: **chia sẻ** văn bản / link / ảnh từ app khác vào Luna (Share Extension); **Siri / Phím tắt**: "Hỏi Luna".
- Mac: biểu tượng **thanh menu**, phím tắt toàn hệ thống **⌥Space** để hỏi nhanh, ⌘N, ⌘, ; mở cùng máy.
- Link `fptchat-app://ask?q=...&send=1` để mở app với câu hỏi (dùng trong Phím tắt / Shortcuts).

## Đồng bộ iPhone ↔ Mac 🔄

Dùng chung lịch sử trò chuyện, dự án, tác vụ lên lịch, bộ nhớ, prompt, phong cách, kỹ năng, máy chủ MCP, workspace GitHub và cài đặt chung giữa các máy qua **một repo GitHub riêng tư của bạn**. Không cần máy chủ trung gian.

1. Tạo một GitHub token *fine-grained* có quyền **Contents: Read and write**. Nếu muốn Luna tự tạo repo, thêm quyền **Administration: Read and write**. Nhập token ở Cài đặt → Công cụ → GitHub token trên **từng** máy.
2. Trên máy thứ nhất:
   1. Mở Cài đặt → **🔄 Đồng bộ iPhone ↔ Mac…**.
   2. Bấm **+ Tạo repo riêng tư mới**, hoặc tự tạo một repo Private trống tại github.com/new rồi nhập `owner/tên-repo`.
   3. Đặt **mật khẩu đồng bộ** (ít nhất 8 ký tự).
   4. Bấm **Bật đồng bộ**.
3. Trên máy kia: nhập đúng repo đó và **cùng mật khẩu**, rồi bấm **Bật đồng bộ**. Máy này nhận dữ liệu từ máy thứ nhất. Dữ liệu đang có trên nó được gộp vào, không mất.

Cách hoạt động:
- **Mã hoá:** mọi dữ liệu được mã hoá ngay trên máy trước khi đẩy lên, bằng AES-256-GCM với khoá sinh từ mật khẩu (PBKDF2, 600 000 vòng). GitHub chỉ lưu dữ liệu đã mã hoá. Nếu quên mật khẩu thì không đọc được dữ liệu trong repo, nhưng dữ liệu trên từng máy vẫn còn.
- **Lúc đồng bộ:** khi mở app, vài giây sau mỗi thay đổi, 2 phút một lần khi app đang mở, và khi chuyển sang app khác. Cạnh nút Cài đặt hiện 🔄 khi đang đồng bộ, ⚠️ khi đồng bộ lỗi.
- **Trả lời trên hai máy cùng lúc:** nếu cùng một cuộc trò chuyện được trả lời trên cả hai máy trước khi kịp đồng bộ, Luna giữ **cả hai** câu trả lời thành hai nhánh ‹ 1/2 ›.
- **Xoá:** xoá trên máy này thì máy kia cũng xoá.
- **Khoá và mật khẩu:** API key **không** được đồng bộ, trừ khi bật ô "Đồng bộ cả API key". Token GitHub và mật khẩu đồng bộ không bao giờ rời khỏi máy.
- **Tác vụ lên lịch:** mỗi tác vụ chỉ chạy trên một máy, chọn ở mục "Chạy trên" khi sửa tác vụ, để không bị chạy hai lần.
- **Riêng từng máy:** thư mục workspace trên máy và mật khẩu bảo vệ dữ liệu (vault) không được đồng bộ.

## Chạy thử trên máy tính
```bash
python3 -m http.server 8000      # hoặc: npm start
# mở http://localhost:8000
```
Lần đầu mở, app sẽ hiện **Cài đặt** → dán API key (mặc định FPT AI Marketplace) → **Lưu**. Thêm nguồn khác ở **🌐 Nguồn AI khác**.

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

## Lỗi "Không kết nối được tới API (Load failed)"
`Load failed` (Safari/iPhone/Mac) và `Failed to fetch` (Chrome/Edge) là lỗi chung của trình duyệt: request **không tới được
máy chủ hoặc bị chặn trước khi có phản hồi**, nên trình duyệt không cho biết lý do. Luna giờ hiện thông báo cụ thể hơn
theo từng trường hợp:

| Bạn đang dùng | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| **Trình duyệt / PWA** | Máy chủ API không cho phép CORS (gọi thẳng từ trang web) | Dùng app Luna cho iOS/macOS/Windows (không bị CORS), hoặc proxy bên dưới |
| Trình duyệt, trang `https://` | Base URL là `http://…` (không phải localhost) → bị chặn "mixed content" | Dùng địa chỉ `https://` |
| **App iOS/macOS/Windows** | Mất mạng, sai Base URL, DNS, VPN/tường lửa chặn | Thông báo lỗi giờ ghi rõ tên máy chủ và lý do của hệ điều hành |
| **Điện thoại truy cập từ xa** | Mất kết nối tới máy tính (máy ngủ, đổi Wi-Fi) | Mở lại app trên máy tính, quét lại mã QR |
| Ollama trên trình duyệt | Ollama chặn CORS | `OLLAMA_ORIGINS=* ollama serve` |

### Câu trả lời dừng giữa chừng
Nếu kết nối bị đóng trước khi model trả lời xong (máy chủ/gateway cắt khi model suy nghĩ lâu, đổi mạng, hoặc trên iPhone
khoá màn hình / chuyển app trong lúc chờ), Luna giữ phần đã nhận, hiện thông báo **"Kết nối bị ngắt…"** và nút **Tiếp tục ▸**.
App cũng giải thích các trường hợp kết thúc mà không có câu trả lời: hết giới hạn token cho phần suy nghĩ (tăng hoặc để trống
"Số token tối đa") hoặc bị bộ lọc nội dung chặn.

**Số lượt dùng công cụ:** mỗi câu trả lời được gọi công cụ (tìm web, đọc trang, đọc/sửa file…) tối đa 20 lượt — chỉnh ở
Cài đặt → Công cụ (5–50; subagent tối đa 10). Hết lượt, Luna không dừng lại mà yêu cầu model trả lời ngay từ những gì đã
tìm được (gửi `tool_choice: "none"`; máy chủ nào không hỗ trợ thì gửi lại lịch sử công cụ dạng văn bản).

Trên iPhone, app xin iOS thêm thời gian chạy nền
để câu trả lời không bị cắt ngay khi khoá máy, nhưng iOS chỉ cho một khoảng ngắn — tốt nhất giữ Luna mở khi chờ câu trả lời dài.

Nút **Kiểm tra kết nối** (Cài đặt) và **Kiểm tra** (từng nguồn) cũng giải thích lỗi 401/403 (sai key, key chưa được cấp quyền)
và 404 (sai Base URL — thường thiếu `/v1`).

### Proxy CORS cho FPT AI (chỉ cần khi dùng trình duyệt)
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
- `Luna-macOS` → file `Luna-macOS.zip`
- `Luna-iOS-unsigned` → file `Luna-iOS-unsigned.ipa`

Vào tab **Actions** của repo → chọn lần chạy mới nhất có dấu ✅ → kéo xuống mục **Artifacts**.

**macOS:** giải nén → kéo `Luna.app` vào Applications. App chỉ được ký ad-hoc, nên lần đầu
macOS sẽ chặn. Chuột phải → **Open** → **Open**. Nếu vẫn bị chặn, vào **System Settings → Privacy & Security → Open Anyway**,
hoặc chạy `xattr -cr /Applications/Luna.app` trong Terminal.

**iPhone:** file `.ipa` chưa ký, phải ký bằng Apple ID của bạn trước khi cài:
1. Cài [Sideloadly](https://sideloadly.io) (Windows hoặc Mac), cắm iPhone vào máy bằng cáp.
2. Kéo file `.ipa` vào Sideloadly, nhập Apple ID → **Start**.
3. Trên iPhone: **Cài đặt → Cài đặt chung → VPN & Quản lý thiết bị** → tin cậy Apple ID của bạn.
4. iOS 16 trở lên: bật **Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển**.

Nếu Sideloadly báo lỗi khi ký (thường do Share Extension / App Group với Apple ID miễn phí), bật
**Advanced Options → Remove app extensions** rồi cài lại. App vẫn chạy đủ, chỉ mất mục "Chia sẻ → Luna".

Với Apple ID miễn phí, app hết hạn sau **7 ngày**, khi đó cần ký lại. Tài khoản Apple Developer
($99/năm) cho thời hạn 1 năm và có thể phát hành qua TestFlight.

### Tự build bằng Xcode (cần máy Mac)
```bash
cd apple && ./setup.sh     # cài xcodegen nếu thiếu, tạo Luna.xcodeproj và mở nó
```
Chạy lại `./setup.sh` sau mỗi lần `git pull` có thay đổi trong `apple/` (file .xcodeproj được sinh ra, không nằm trong git).
Cách tay: `brew install xcodegen`, `cd apple && xcodegen generate`, `open Luna.xcodeproj`.
- **Mac:** chọn scheme `Luna_macOS` → ⌘R.
- **iPhone:** chọn scheme `Luna_iOS`, cắm iPhone vào, vào **Signing & Capabilities** chọn Team
  (Apple ID của bạn) cho cả `Luna_iOS` và `LunaShare`, đổi Bundle Identifier / App Group
  (`group.com.local.fptchat`, khai báo trong `project.yml` và `apple/Shared/SharedStore.swift`) nếu báo trùng → ⌘R.

> **Nâng cấp từ bản "FPT Chat"** (app vẫn hiện tên/logo cũ, hoặc lỗi
> *Build input file cannot be found: …/FPTChatApp.swift* — nghĩa là bạn đang mở project cũ):
> 1. `git pull`, rồi `cd apple && ./setup.sh` — script xoá `FPTChat.xcodeproj` cũ, tạo **`Luna.xcodeproj`** và mở nó.
> 2. Từ nay chỉ mở `Luna.xcodeproj`.
> 3. **Product → Clean Build Folder** (⇧⌘K). Chọn lại Team cho `Luna_iOS` và `LunaShare` (target đã đổi tên).
> 4. Build lên iPhone: **cài đè, không xoá app cũ** — cùng bundle id nên giữ nguyên lịch sử chat và API key
>    (xoá app sẽ mất dữ liệu). Nếu icon trên màn hình chính chưa đổi, khởi động lại iPhone.
> 5. Trên Mac: xoá `FPTChat.app` cũ (trong Applications hoặc thư mục DerivedData) để Dock/Spotlight không mở nhầm bản cũ.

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
1. Vào tab **Actions** của repo → workflow **Windows app** → lần chạy mới nhất → tải artifact **Luna-Windows** (file zip).
2. Giải nén ra, chọn một trong hai:
   - `Luna-Windows-Setup.exe`: bản cài đặt, có shortcut trên Desktop và Start Menu;
   - `Luna-Windows-Portable.exe`: chạy luôn, không cần cài.
3. Bản cài chưa được ký số nên Windows SmartScreen sẽ báo *"Windows protected your PC"*. Bấm **More info → Run anyway**.

### Tự chạy / build từ mã nguồn
```bash
cd desktop
npm install
npm start        # chạy app ở chế độ phát triển
npm run dist     # build bản cài (chạy trên Windows) → desktop/dist/
```

## Bảo mật
Không có hệ thống nào an toàn tuyệt đối. App được thiết kế theo nguyên tắc **phòng thủ nhiều lớp**: một lớp bị vượt qua thì các lớp sau vẫn chặn. Các kịch bản tấn công dưới đây đều có kiểm thử tự động (`tests/security.test.mjs` và phần "security" trong `tests/electron.test.mjs`).

**Bí mật**
- API key đã lưu chỉ hiện phần đầu và cuối (`sk-abc••••••••wxyz`). iOS/macOS: Keychain; Windows: mã hoá DPAPI; trình duyệt: `localStorage`, hoặc được mã hoá nếu bật mật khẩu dữ liệu.
- **Mật khẩu bảo vệ dữ liệu** (Cài đặt → Bảo mật): mã hoá lịch sử, dự án, tác vụ, bộ nhớ, prompt, máy chủ MCP (và API key trên bản web) bằng AES‑256‑GCM, khoá dẫn xuất từ mật khẩu (PBKDF2‑SHA256, 600 000 vòng). App khoá khi mở và tự khoá khi không dùng. Quên mật khẩu thì mất dữ liệu.
- File sao lưu (Xuất dữ liệu) không chứa token MCP và quyền thư mục. Khi nhập, máy chủ MCP ở trạng thái tắt.

**Chống rò rỉ dữ liệu khi AI bị "dắt mũi" (prompt injection)**
- Trang chạy dưới Content‑Security‑Policy: không inline script, không `eval`, ảnh chỉ từ app hoặc dữ liệu nhúng. Bản Windows thêm một lớp nữa: trang không tự kết nối được tới máy chủ nào khác.
- Ảnh từ web trong câu trả lời **không tự tải** (một URL ảnh có thể mang dữ liệu đi). Ảnh hiện thành liên kết để bạn tự mở.
- Xem trước artifact (HTML/SVG/Mermaid) và trình chạy code nằm trong khung cô lập: không mạng, không truy cập bộ nhớ hay API key, không popup/form, không tự điều hướng ra ngoài (app gốc chặn thêm ở tầng native).
- Khi cuộc trò chuyện có dữ liệu riêng (workspace, file đính kèm, tài liệu dự án), mọi công cụ gửi dữ liệu ra ngoài (đọc web, tìm kiếm, MCP) đều **hỏi bạn trước** và hiện đúng nội dung sẽ gửi. Tạo tác vụ theo lịch luôn hỏi.
- Ghi/sửa file trong workspace luôn hỏi, trừ khi bạn bật tự ghi cho workspace đó.

**Quyền trên máy**
- Cầu nối native chỉ nhận lệnh từ trang chính của app, không từ iframe hay trang khác.
- Workspace: chỉ đọc/ghi trong thư mục bạn đã chọn. Chặn `..`, symlink trỏ ra ngoài và file quá lớn.
- Máy chủ MCP chạy lệnh cục bộ (stdio): **mỗi lệnh phải được bạn duyệt** trên máy tính. Đổi lệnh, tham số hoặc biến môi trường thì phải duyệt lại.
- App Windows chỉ xin micro (đọc chính tả) và thông báo. Camera, vị trí, USB… đều bị từ chối. Không cho nhúng webview. Bản cài bật Electron Fuses: tắt `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect`; kiểm tra toàn vẹn `app.asar`; mã hoá cookie. Các biến môi trường dùng cho kiểm thử bị bỏ qua ở bản cài.
- Liên kết `fptchat-app://ask?q=…` chỉ điền sẵn câu hỏi, **không bao giờ tự gửi**.

**Truy cập từ xa**
- Ghép đôi bằng mã QR dùng một lần, hết hạn sau 10 phút. Mỗi thiết bị mới phải được bạn bấm **Cho phép** trên máy tính.
- Mỗi thiết bị có token riêng (máy tính chỉ lưu hash), thu hồi được từng cái. Sai mã 10 lần thì địa chỉ đó bị khoá 15 phút. Từ chối mọi request do trang web khác gửi tới (chống CSRF/DNS rebinding).
- API key và token MCP không bao giờ gửi sang điện thoại; máy tính tự gắn vào khi chuyển tiếp request. Điện thoại không chạy được máy chủ MCP chưa được duyệt trên máy tính.
- Kết nối trong LAN là HTTP **không mã hoá**: chỉ bật trên Wi‑Fi tin cậy. Ra ngoài thì dùng Tailscale hoặc VPN (có mã hoá).

**Giới hạn còn lại (cần biết)**
- Ai đang dùng máy của bạn khi app đã mở khoá thì xem được mọi thứ. Hãy khoá máy tính/điện thoại khi rời đi.
- Nội dung gửi tới các nguồn AI bạn dùng và các máy chủ MCP bạn bật thì phụ thuộc chính sách của bên đó.
- Bản web (PWA) chạy trong trình duyệt: tiện ích mở rộng độc hại của trình duyệt có thể đọc trang. Dữ liệu nhạy cảm nên dùng app gốc.
- Bản cài Windows/iOS chưa ký số thương mại (SmartScreen/Apple sẽ cảnh báo). Chỉ tải từ GitHub Actions của repo này.

## Kiểm thử
```bash
npm install && npx playwright install chromium
npm test        # 24 kiểm thử end-to-end với API giả lập
npm run test:security   # 10 kịch bản tấn công (XSS, rò rỉ qua ảnh, artifact, prompt injection, mã hoá…)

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
js/features/          dự án, bộ nhớ, phong cách, prompt, file, artifacts, giọng nói (vi-speech: chuẩn hoá
                      tiếng Việt), hội thoại giọng nói, nghiên cứu sâu, canvas, chia sẻ, tìm kiếm,
                      model được phép, thống kê, lịch tác vụ, workspace, kỹ năng, sandbox chạy code,
                      Excel/Word, MCP, truy cập từ xa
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
