-- 0024: 주식 분할로 환산한 의견 표시 (SPEC §7.3, 사용자 결정 2026-12-25).
-- 분할이 적용되면 의견의 목표가·기록 당시 가격을 새 단위로 바꾸고, 바꾼 비율을 여기 곱해 둔다 (8:1이면 8, 없으면 1).
-- 결론·논리 글에는 옛 숫자가 남으므로 화면과 MCP가 이 값으로 환산 사실을 알려 준다.
ALTER TABLE views ADD COLUMN split_factor REAL NOT NULL DEFAULT 1;
