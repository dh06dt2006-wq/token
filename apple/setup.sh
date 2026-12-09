#!/bin/bash
# Creates (or refreshes) the Xcode project for Luna and opens it. Run on a Mac: cd apple && ./setup.sh
# Use it after every git pull that touches apple/: the .xcodeproj is generated and not in git,
# so an old one (e.g. FPTChat.xcodeproj from before the rename) points at files that no longer exist.
set -e
cd "$(dirname "$0")"

if ! command -v xcodegen >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Đang cài xcodegen…"
    brew install xcodegen
  else
    echo "Cần xcodegen. Cài Homebrew (https://brew.sh) rồi chạy: brew install xcodegen" >&2
    exit 1
  fi
fi

if [ -d FPTChat.xcodeproj ]; then
  echo "Đóng Xcode và xoá project cũ FPTChat.xcodeproj…"
  osascript -e 'quit app "Xcode"' >/dev/null 2>&1 || true
  sleep 1
  rm -rf FPTChat.xcodeproj
  rm -rf ~/Library/Developer/Xcode/DerivedData/FPTChat-* 2>/dev/null || true
fi

xcodegen generate
open Luna.xcodeproj

echo
echo "Xong. Trong Xcode:"
echo "  1. Product → Clean Build Folder (⇧⌘K)"
echo "  2. Signing & Capabilities: chọn Team cho Luna_iOS và LunaShare (iPhone)"
echo "  3. Chọn scheme Luna_iOS hoặc Luna_macOS → ⌘R"
echo "iPhone: cài đè lên app cũ, KHÔNG xoá app (xoá sẽ mất lịch sử chat)."
