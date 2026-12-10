# Kế hoạch (bản nháp): đưa project AI-v1 vào phần chat của Luna, dưới dạng công cụ cho AI

> **Trạng thái:** đây là bản nháp. Mình **chưa đọc được code** của `/Users/duyenle/PycharmProjects/AI-v1`. Thư mục này nằm trên máy SGN-PC-DuyenLP3, mà máy đó chưa cho phiên cloud truy cập. Các mục đánh dấu ❓ sẽ được điền sau khi đọc code.

## Bối cảnh
- AI-v1 là một project Python (PyCharm) trên máy Mac của bạn.
- Bạn muốn các chức năng của AI-v1 trở thành **công cụ mà model trong Luna gọi được khi chat**, giống các công cụ đang có như tìm kiếm web, đọc trang web, máy tính.
- Kết quả mong muốn: khi chat, model tự gọi chức năng của AI-v1. Kết quả hiện trong bước công cụ, rồi model dùng kết quả đó để trả lời.

## Hướng đề xuất: biến AI-v1 thành một máy chủ MCP
Luna đã có sẵn trình kết nối MCP (`js/features/mcp.js`). Công cụ của máy chủ MCP tự được đưa cho model, có bước xin phép, có hiển thị và có test. Vì vậy cách gọn nhất là **cho AI-v1 nói chuyện bằng MCP**. Như vậy gần như không phải sửa phần chat của Luna.

1. **Trong AI-v1:** thêm file `mcp_server.py`, dùng gói `mcp` chính thức của Python (`FastMCP`).
   - Mỗi chức năng chính trở thành một `@mcp.tool()`, có mô tả bằng tiếng Việt và tham số có kiểu rõ ràng.
   - Danh sách chức năng cụ thể: ❓ (cần đọc code).
2. **Cách chạy:** mặc định là **Streamable HTTP** (`mcp.run(transport="streamable-http")`), vì đây là cách duy nhất cả iPhone lẫn Mac đều kết nối được. Trong Luna, kiểu stdio hiện chỉ dùng được trên app Windows và qua Truy cập từ xa.
   - **Trên Mac:** địa chỉ `http://localhost:8000/mcp`. Proxy của Luna đã cho phép `http://localhost`.
   - **Trên iPhone:** cần một địa chỉ `https://` mà điện thoại gọi tới được. Có hai cách: dùng tunnel (Cloudflare Tunnel hoặc Tailscale Funnel), hoặc dùng tính năng Truy cập từ xa có sẵn của Luna để điện thoại đi qua máy tính. ❓ Chọn cách nào tuỳ việc AI-v1 có cần chạy trên Mac hay không.
   - **Bảo vệ:** yêu cầu một token Bearer, đặt trong biến môi trường `AI_V1_MCP_TOKEN`. Luna đã hỗ trợ trường token cho máy chủ MCP kiểu HTTP.
3. **Trong Luna:**
   - Thêm "AI-v1" vào danh sách gợi ý máy chủ MCP (`js/features/mcp.js`, khoảng dòng 16), kèm hướng dẫn chạy.
   - Bổ sung kiểu stdio cho app macOS nếu bạn muốn Luna trên Mac tự khởi động `python mcp_server.py` mà không phải mở terminal. Việc này cần một bridge Swift giống `mcpStart`/`mcpStop` của bản Windows. ❓ Tuỳ chọn.
4. **Tài liệu:** thêm mục "Dùng AI-v1 trong Luna" vào README của cả hai project.

## Kiểm tra
- **Trong AI-v1:** test bằng pytest cho từng công cụ, và chạy thử với MCP Inspector (`npx @modelcontextprotocol/inspector`).
- **Trong Luna:** test e2e với một máy chủ MCP HTTP giả có cùng các công cụ (test MCP hiện có làm mẫu). Kiểm tra model gọi đúng công cụ, kết quả hiện ra và việc xin phép chạy đúng.
- **Trên máy thật:** chạy `python mcp_server.py` trên Mac, thêm máy chủ trong Luna (Cài đặt → MCP), rồi hỏi một câu cần dùng AI-v1.

## Việc cần làm để hoàn thiện kế hoạch
Bật cho phiên này đọc được AI-v1:
1. Cập nhật app Claude trên máy SGN-PC-DuyenLP3.
2. Cho phép phiên cloud dùng thư mục AI-v1 (Settings → Claude Code → Remote Control).

Sau đó mình đọc code, điền các mục ❓ và xuất file `docs/ke-hoach-tich-hop-AI-v1.md`.
