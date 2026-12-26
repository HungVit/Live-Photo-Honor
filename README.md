# HONOR Live Photo → TikTok Motion Photo

Trang web chạy **100% cục bộ (local) trên trình duyệt của người dùng**, giúp chuyển đổi ảnh **HONOR Moving Photo (`.jpg`)** sang chuẩn **Google / Android Motion Photo** để đăng được dưới dạng Live Photo lên TikTok.

## Vì sao ảnh Live Photo của HONOR không đăng được lên TikTok?

| Thành phần | Chuẩn Google / Android Motion Photo | Chuẩn HONOR Moving Photo |
| :--- | :--- | :--- |
| **Định dạng tệp** | `.jpg` (nhúng MP4 ở cuối) | `.jpg` (nhúng MP4 ở cuối) |
| **Thẻ XMP nhận diện** | `Camera:MotionPhoto = 1` hoặc `MicroVideo = 1` | Không có |
| **Cách định vị đoạn video** | Dùng thẻ `GContainer:ItemLength` (`Container:Directory`) hoặc `MicroVideoOffset` | Dùng chuỗi nội bộ `HiHonor_CWMV2` và đuôi `LIVE_...` |
| **Khả năng đọc của TikTok** | Dễ nhận diện qua API chuẩn của Android | Bị bỏ qua và coi là ảnh tĩnh vì TikTok không quét chuỗi độc quyền của HONOR |

## Cách chạy local trên máy khách

### Cách 1: Chạy trực tiếp trên Windows
Nhấp đúp vào `start.bat` hoặc mở terminal trong thư mục dự án:

```powershell
npm install
npm run build
npm start
```

Server local sẽ mở tại `http://localhost:4173` (và hiển thị thêm địa chỉ LAN để mở ngay trên điện thoại HONOR nếu dùng chung Wi-Fi).

### Cách 2: Chạy chế độ phát triển (Vite Dev Server)
```powershell
npm run dev
```

### Cách 3: Mở file tĩnh offline
Sau khi chạy `npm run build`, tệp `dist/index.html` đã được đóng gói thành một tệp HTML độc lập (single-file) và có thể mở trực tiếp trên trình duyệt mà không cần server.

## Kiểm thử
```powershell
npm test
```
